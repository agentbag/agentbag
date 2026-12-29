import { randomUUID } from "node:crypto"
import { eq } from "drizzle-orm"
import { afterAll, afterEach, expect, test, vi } from "vitest"
import { client, db } from "../db"
import { bag, rateLimit, session, user } from "../db/schema"
import * as audit from "../services/audit"
import {
  authenticatorCode,
  Browser,
  mailedToken,
  mailsTo,
  newAccount,
  PASSWORD,
} from "../testing"
import { createAuthHandler } from "./handler"
import { createAuth } from "./index"

afterAll(() => client.end())
afterEach(() => vi.unstubAllGlobals())

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-/

async function auditKinds(accountId: string) {
  return (await audit.list(accountId)).map((event) => event.kind)
}

test("a person signs up, sets a password behind the mailed link and signs in", async () => {
  const email = `${randomUUID()}@example.com`
  const browser = new Browser()

  expect((await browser.signUp(email)).status).toBe(200)
  expect(await browser.session()).toBeNull()

  expect((await browser.signIn(email)).status).toBe(401)

  const token = await mailedToken(email, /^Set your/)
  const set = { newPassword: PASSWORD, token }
  expect((await browser.request("/reset-password", set)).status).toBe(200)
  expect(await browser.session()).toBeNull()
  // The link works once.
  expect((await browser.request("/reset-password", set)).status).toBe(400)

  expect((await browser.signIn(email, "not the password")).status).toBe(401)
  expect((await browser.signIn(email)).status).toBe(200)
  const current = await browser.session()
  expect(current?.user).toMatchObject({ email, emailVerified: true })
  expect(current?.user.id).toMatch(UUID_V7)
  expect(await audit.list(current?.user.id ?? "")).toMatchObject([
    {
      kind: "signed_in",
      details: { method: "password" },
      ipAddress: browser.address,
    },
  ])
})

test("a new account has one bag, named personal", async () => {
  const { id } = await newAccount()

  const bags = await db.select().from(bag).where(eq(bag.accountId, id))

  expect(bags).toMatchObject([
    { name: "Personal", slug: "personal", headSeq: 0, isPublic: false },
  ])
})

test("signing up with a taken address gives nothing away", async () => {
  const { email } = await newAccount()

  const taken = await (await new Browser().signUp(email)).text()
  const fresh = await (
    await new Browser().signUp(`${randomUUID()}@example.com`)
  ).text()

  expect(taken).toBe('{"status":true}')
  expect(fresh).toBe(taken)
  expect(
    await db.select().from(user).where(eq(user.email, email))
  ).toHaveLength(1)
})

test("with two-step login a password alone opens no session", async () => {
  const { id, email, browser } = await newAccount()
  const enabled = await browser.request("/two-factor/enable", {
    password: PASSWORD,
  })
  const { totpURI, backupCodes } = await enabled.json()
  const confirmed = await browser.request("/two-factor/verify-totp", {
    code: authenticatorCode(totpURI),
  })
  expect(confirmed.status).toBe(200)

  const other = new Browser()
  const challenge = await other.signIn(email)
  expect(await challenge.json()).toMatchObject({ twoFactorRedirect: true })
  expect(await other.session()).toBeNull()

  const wrong = await other.request("/two-factor/verify-totp", {
    code: "000000",
  })
  expect(wrong.status).toBe(401)
  expect(await other.session()).toBeNull()

  const right = await other.request("/two-factor/verify-totp", {
    code: authenticatorCode(totpURI),
  })
  expect(right.status).toBe(200)
  expect((await other.session())?.user.id).toBe(id)

  // The first sign-in, the setup and the finished challenge, but not the
  // password that was still waiting for its second step.
  expect(await auditKinds(id)).toEqual([
    "signed_in",
    "two_factor_enabled",
    "signed_in",
  ])

  for (const expected of [200, 401]) {
    const lost = new Browser()
    await lost.signIn(email)
    const used = await lost.request("/two-factor/verify-backup-code", {
      code: backupCodes[0],
    })
    expect(used.status).toBe(expected)
  }
})

test("turning two-step login off is written to the audit log", async () => {
  const { id, browser } = await newAccount()
  const enabled = await browser.request("/two-factor/enable", {
    password: PASSWORD,
  })
  const { totpURI } = await enabled.json()
  await browser.request("/two-factor/verify-totp", {
    code: authenticatorCode(totpURI),
  })
  const refused = await browser.request("/two-factor/disable", {
    password: "not the password",
  })
  expect(refused.status).toBe(400)
  await browser.request("/two-factor/disable", { password: PASSWORD })

  expect(await auditKinds(id)).toEqual([
    "two_factor_disabled",
    "two_factor_enabled",
    "signed_in",
  ])
})

test("a password reset ends every session", async () => {
  const { id, email, browser } = await newAccount()
  await browser.request("/request-password-reset", { email })
  const token = await mailedToken(email, /Reset/)

  const reset = await new Browser().request("/reset-password", {
    newPassword: "another long password",
    token,
  })

  expect(reset.status).toBe(200)
  expect(await browser.session()).toBeNull()
  expect((await browser.signIn(email)).status).toBe(401)
  expect((await browser.signIn(email, "another long password")).status).toBe(
    200
  )
  expect(await auditKinds(id)).toContain("password_changed")
})

test("a session that is ended stops working at once", async () => {
  const { id, browser } = await newAccount()
  expect(await browser.session()).not.toBeNull()

  await db.delete(session).where(eq(session.userId, id))

  expect(await browser.session()).toBeNull()
})

test("a passkey must check who holds the device", async () => {
  const { browser } = await newAccount()
  const path = "/passkey/generate-register-options"

  expect((await new Browser().request(path)).status).toBe(401)
  expect(await (await browser.request(path)).json()).toMatchObject({
    rp: { id: "agentbag.test" },
    authenticatorSelection: {
      residentKey: "required",
      userVerification: "required",
    },
  })
})

test("sign-in attempts are counted per Cloudflare address in the database", async () => {
  const browser = new Browser()
  const nobody = `${randomUUID()}@example.com`
  const statuses: number[] = []
  for (let attempt = 0; attempt < 4; attempt++) {
    statuses.push((await browser.signIn(nobody)).status)
  }

  expect(statuses).toEqual([401, 401, 401, 429])
  expect((await new Browser().signIn(nobody)).status).toBe(401)
  const counted = await db.select().from(rateLimit)
  expect(counted.some((row) => row.key.includes(browser.address))).toBe(true)
})

test("with a Turnstile key, sign-up needs a passed check", async () => {
  const asked: unknown[] = []
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body)
    asked.push(body)
    const success = body.response === "passed"
    return Response.json({ success, hostname: "agentbag.test" })
  })
  const { handler } = createAuth({
    turnstileSecretKey: "turnstile-key",
    signUpOpen: true,
  })
  const browser = new Browser(createAuthHandler(handler))
  const email = `${randomUUID()}@example.com`
  const answer = (value: string) => ({ "x-captcha-response": value })

  expect((await browser.signUp(email)).status).toBe(400)
  expect((await browser.signUp(email, answer("failed"))).status).toBe(403)
  expect(mailsTo(email)).toHaveLength(0)
  expect((await browser.signUp(email, answer("passed"))).status).toBe(200)

  expect(asked).toHaveLength(2)
  expect(asked[1]).toMatchObject({
    secret: "turnstile-key",
    remoteip: browser.address,
  })
  expect((await browser.signIn(email)).status).toBe(401)
  expect(asked).toHaveLength(2)
})
