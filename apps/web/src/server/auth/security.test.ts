import { randomUUID } from "node:crypto"
import { format } from "node:util"
import { and, eq } from "drizzle-orm"
import { afterAll, afterEach, expect, test, vi } from "vitest"
import { client, db } from "../db"
import {
  account,
  deviceGrant,
  passkey,
  session,
  user,
  verification,
} from "../db/schema"
import * as audit from "../services/audit"
import * as deviceGrants from "../services/deviceGrants"
import { forget } from "../services/rateLimits"
import {
  addMachine,
  authenticatorCode,
  Browser,
  call,
  mailedLink,
  mailedToken,
  mailsTo,
  newAccount,
  newAddress,
  newPasskey,
  PASSWORD,
  settled,
} from "../testing"
import { approveFromBrowser } from "./approve-device"
import { createAuthHandler } from "./handler"
import { auth, createAuth } from "./index"

afterAll(() => client.end())
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const NEW_PASSWORD = "another long password"
const newEmail = () => `${randomUUID()}@example.com`

const machineDetails = (installationId: string = randomUUID()) => ({
  installationId,
  name: "laptop",
  os: "linux",
  agents: [],
  cliVersion: "1.0.0",
})

function givePasskey(userId: string) {
  return db.insert(passkey).values({
    userId,
    credentialID: randomUUID(),
    publicKey: "key",
    counter: 0,
    deviceType: "singleDevice",
    backedUp: false,
  })
}

const passkeysOf = (id: string) =>
  db.select().from(passkey).where(eq(passkey.userId, id))

async function resetPassword(email: string, newPassword = NEW_PASSWORD) {
  await new Browser().request("/request-password-reset", { email })
  const token = await mailedToken(email, /Reset/)
  return new Browser().request("/reset-password", { newPassword, token })
}

/** Everything written to the log while `run` ran, as the console prints it. */
async function logged(run: () => Promise<unknown>) {
  const lines: string[] = []
  for (const level of ["debug", "info", "log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => {
      lines.push(format(...args))
    })
  }
  await run()
  await settled()
  return lines.join("\n")
}

/** Makes PostgreSQL refuse every query outside a transaction that matches. */
function breakQueries(pattern: RegExp) {
  const real = client.unsafe.bind(client)
  vi.spyOn(client, "unsafe").mockImplementation(((
    query: string,
    ...rest: [never, never]
  ) =>
    real(
      pattern.test(query) ? query.replace(pattern, '"missing"') : query,
      ...rest
    )) as typeof client.unsafe)
}

// Signing up

test("signing up with somebody's address gives no password to it", async () => {
  const email = newEmail()
  const attacker = new Browser()
  const planted = {
    email,
    name: "Attacker",
    password: "attacker password 1",
    image: "https://evil.example/face.png",
  }
  expect((await attacker.request("/sign-up/email", planted)).status).toBe(200)
  await vi.waitFor(() => expect(mailsTo(email)).toHaveLength(1))
  expect((await attacker.signIn(email, planted.password)).status).toBe(401)
  expect(await attacker.session()).toBeNull()

  const victim = new Browser()
  await victim.signUp(email)
  await vi.waitFor(() => expect(mailsTo(email)).toHaveLength(2))
  const token = await mailedToken(email, /password/)
  const set = await victim.request("/reset-password", {
    newPassword: PASSWORD,
    token,
  })
  expect(set.status).toBe(200)

  expect((await attacker.signIn(email, planted.password)).status).toBe(401)
  expect((await victim.signIn(email)).status).toBe(200)
  const [row] = await db.select().from(user).where(eq(user.email, email))
  expect(row).toMatchObject({ emailVerified: true, name: "", image: null })
})

test("nobody can sign in before the mailed link was used", async () => {
  const email = newEmail()
  const browser = new Browser()
  await browser.signUp(email)
  await mailedToken(email, /password/)

  expect((await browser.signIn(email)).status).toBe(401)
  expect((await browser.signIn(email, "")).status).toBe(401)
  expect(await browser.session()).toBeNull()
  const [row] = await db.select().from(user).where(eq(user.email, email))
  expect(row?.emailVerified).toBe(false)
})

test("a sign-up answers the same for a new, a waiting and a used address", async () => {
  const { email: used } = await newAccount()
  const fresh = newEmail()
  const answers: string[] = []
  for (const email of [fresh, fresh, used]) {
    const response = await new Browser().signUp(email)
    const headers = [...response.headers].filter(([name]) => name !== "date")
    answers.push(
      JSON.stringify([response.status, headers, await response.text()])
    )
  }

  expect(answers[0]).toContain("200")
  expect(new Set(answers).size).toBe(1)

  await vi.waitFor(() => expect(mailsTo(fresh)).toHaveLength(2))
  for (const mail of mailsTo(fresh)) {
    expect(mail.text).toContain("https://agentbag.test/set-password?token=")
  }
  const mail = await vi.waitFor(() => {
    const found = mailsTo(used).find(({ subject }) => /already/.test(subject))
    if (!found) throw new Error("No mail about the account")
    return found
  })
  expect(mail.text).toContain("https://agentbag.test/sign-in")
  expect(mail.text).not.toContain("token=")
})

test("two sign-ups at once make one account and answer alike", async () => {
  const email = newEmail()
  const answers = await Promise.all(
    Array.from({ length: 4 }, () => new Browser().signUp(email))
  )
  expect(answers.map(({ status }) => status)).toEqual([200, 200, 200, 200])
  expect(
    await db.select().from(user).where(eq(user.email, email))
  ).toHaveLength(1)
})

test("the old confirmation link is gone", async () => {
  for (const path of [
    "/verify-email?token=x",
    "/reset-password/x?callbackURL=/",
  ]) {
    expect((await new Browser().request(path)).status, path).toBe(404)
  }
  const again = { email: newEmail() }
  const resend = await new Browser().request("/send-verification-email", again)
  expect(resend.status).toBe(404)
})

// Links

test("mailed links go to our own pages whatever the caller asks for", async () => {
  const { email: known } = await newAccount()
  for (const target of ["/device?code=BBBB-BBBB", "https://evil.example/x"]) {
    const fresh = newEmail()
    const signUp = { email: fresh, callbackURL: target }
    const reset = { email: known, redirectTo: target }
    const answers = [
      await new Browser().request("/sign-up/email", signUp),
      await new Browser().request("/request-password-reset", reset),
    ]
    for (const answer of answers) {
      expect(answer.headers.get("location")).toBeNull()
    }
    await settled()
    const mails = [...mailsTo(fresh), ...mailsTo(known)]
    for (const { text } of mails) {
      expect(text).not.toMatch(/device|evil|callback|redirect/i)
      for (const link of text.match(/https?:\S+/g) ?? []) {
        expect(link).toMatch(
          /^https:\/\/agentbag\.test\/(set|reset)-password\?token=[\w-]+$/
        )
      }
    }
  }
  const link = await mailedLink(known, /Reset/)
  expect(link.pathname).toBe("/reset-password")
})

// Resetting the password

test("a reset takes back everything an attacker may have set up", async () => {
  const { id, email, browser } = await newAccount()
  await givePasskey(id)
  const grant = await deviceGrants.start(machineDetails(), newAddress())
  await deviceGrants.approve(id, grant.userCode)
  const kept = await addMachine(id)
  // A second, older link must die with the reset too.
  await new Browser().request("/request-password-reset", { email })
  const older = await mailedToken(email, /Reset/)

  expect((await resetPassword(email)).status).toBe(200)

  expect(await browser.session()).toBeNull()
  expect(await passkeysOf(id)).toEqual([])
  expect(await db.select().from(session).where(eq(session.userId, id))).toEqual(
    []
  )
  await expect(deviceGrants.poll(grant.deviceCode)).rejects.toMatchObject({
    code: "expired_token",
  })
  const again = { newPassword: "third long password", token: older }
  expect((await new Browser().request("/reset-password", again)).status).toBe(
    400
  )
  expect((await audit.list(id))[0]?.kind).toBe("password_changed")
  // Machines stay.
  expect((await call("GET", "/me", { token: kept.token })).status).toBe(200)
  expect((await browser.signIn(email, NEW_PASSWORD)).status).toBe(200)
})

test("a sign-in that is under way does not outlive a reset", async () => {
  const { id, email } = await newAccount()
  const attacker = new Browser()
  const { password } = await auth.$context
  const verify = password.verify
  const spy = vi.spyOn(password, "verify").mockImplementation(async (data) => {
    const right = await verify(data)
    spy.mockRestore()
    expect((await resetPassword(email)).status).toBe(200)
    return right
  })

  expect((await attacker.signIn(email)).status).toBe(401)

  expect(await attacker.session()).toBeNull()
  expect(await db.select().from(session).where(eq(session.userId, id))).toEqual(
    []
  )
})

test("a password change that is under way does not undo a reset", async () => {
  const { email, browser } = await newAccount()
  const { password } = await auth.$context
  const { verify } = password
  const spy = vi.spyOn(password, "verify").mockImplementation(async (data) => {
    const right = await verify(data)
    spy.mockRestore()
    expect((await resetPassword(email)).status).toBe(200)
    return right
  })

  const change = await browser.request("/change-password", {
    currentPassword: PASSWORD,
    newPassword: "attacker password 1",
    revokeOtherSessions: true,
  })

  expect(change.status).toBe(401)
  expect(await browser.session()).toBeNull()
  const attacker = await browser.signIn(email, "attacker password 1")
  expect(attacker.status).toBe(401)
})

test("changing the password twice at once leaves a password that works", async () => {
  const { email, browser } = await newAccount()
  const change = () =>
    browser.request("/change-password", {
      currentPassword: PASSWORD,
      newPassword: "another password 1",
    })

  await Promise.all([change(), change()])

  const signIn = await new Browser().signIn(email, "another password 1")
  expect(signIn.status).toBe(200)
})

test("a new passkey is written down and told, and none outlives a reset", async () => {
  const { id, email, browser } = await newAccount()
  const add = async (beforeSending = async () => {}) => {
    const path = "/passkey/generate-register-options"
    const options = await (await browser.request(path)).json()
    await beforeSending()
    return browser.request("/passkey/verify-registration", {
      response: newPasskey(options).created,
    })
  }
  expect((await add()).status).toBe(200)
  expect(await passkeysOf(id)).toHaveLength(1)
  expect((await audit.list(id))[0]?.kind).toBe("passkey_added")
  await vi.waitFor(() =>
    expect(mailsTo(email).at(-1)?.kind).toBe("notice_passkey_added")
  )

  // Too old between the two steps.
  const old = new Date(Date.now() - 16 * 60_000)
  const late = await add(async () => {
    await db
      .update(session)
      .set({ createdAt: old })
      .where(eq(session.userId, id))
  })
  expect(late.status).toBe(403)
  await db
    .update(session)
    .set({ createdAt: new Date() })
    .where(eq(session.userId, id))

  // The reset comes while the passkey is being stored.
  const { internalAdapter } = await auth.$context
  const consume = internalAdapter.consumeVerificationValue
  const overtaken = await add(async () => {
    const spy = vi
      .spyOn(internalAdapter, "consumeVerificationValue")
      .mockImplementation(async (identifier) => {
        const value = await consume(identifier)
        spy.mockRestore()
        expect((await resetPassword(email)).status).toBe(200)
        return value
      })
  })
  expect(overtaken.status).toBe(401)
  expect(await passkeysOf(id)).toEqual([])
})

test("a passkey that a reset is just taking away signs nobody in", async () => {
  const { id, browser } = await newAccount()
  const wanted = await browser.request("/passkey/generate-register-options")
  const key = newPasskey(await wanted.json())
  const added = await browser.request("/passkey/verify-registration", {
    response: key.created,
  })
  expect(added.status).toBe(200)

  const signIn = async (visitor: Browser) => {
    const path = "/passkey/generate-authenticate-options"
    const options = await (await visitor.request(path)).json()
    return visitor.request("/passkey/verify-authentication", {
      response: key.signIn(options),
    })
  }
  const owner = new Browser()
  expect((await signIn(owner)).status).toBe(200)
  expect((await owner.session())?.user.id).toBe(id)

  // The reset wrote its event before this request began, and takes effect
  // after the request read the passkey.
  const { internalAdapter } = await auth.$context
  const { createSession } = internalAdapter
  const spy = vi
    .spyOn(internalAdapter, "createSession")
    .mockImplementation(async (...args) => {
      spy.mockRestore()
      await db.delete(passkey).where(eq(passkey.userId, id))
      return createSession(...args)
    })
  const attacker = new Browser()
  expect((await signIn(attacker)).status).toBe(401)
  expect(await attacker.session()).toBeNull()
})

test("a second step that waits does not outlive a reset", async () => {
  const { email, browser } = await newAccount()
  const enabled = await browser.request("/two-factor/enable", {
    password: PASSWORD,
  })
  const { totpURI } = await enabled.json()
  const code = () => authenticatorCode(totpURI)
  await browser.request("/two-factor/verify-totp", { code: code() })
  const attacker = new Browser()
  const challenge = await attacker.signIn(email)
  expect(await challenge.json()).toMatchObject({ twoFactorRedirect: true })

  await resetPassword(email)

  const late = await attacker.request("/two-factor/verify-totp", {
    code: code(),
  })
  expect(late.status).toBe(401)
  expect(await attacker.session()).toBeNull()
})

test("adding a passkey and approving a machine need a sign-in of the last 15 minutes", async () => {
  const { id, browser } = await newAccount()
  const signedInAgo = (minutes: number) =>
    db
      .update(session)
      .set({ createdAt: new Date(Date.now() - minutes * 60_000) })
      .where(eq(session.userId, id))
  const { userCode } = await deviceGrants.start(machineDetails(), newAddress())
  const options = () => browser.request("/passkey/generate-register-options")

  await signedInAgo(16)
  expect((await options()).status).toBe(403)
  expect(await approveFromBrowser(browser.headers, userCode)).toEqual({
    status: "sign_in_required",
  })

  await signedInAgo(14)
  expect((await options()).status).toBe(200)
  expect(await approveFromBrowser(browser.headers, userCode)).toEqual({
    status: "approved",
  })
})

test("security changes are told by mail, without links", async () => {
  const { id, email, browser } = await newAccount()
  const enabled = await browser.request("/two-factor/enable", {
    password: PASSWORD,
  })
  const { totpURI } = await enabled.json()
  await browser.request("/two-factor/verify-totp", {
    code: authenticatorCode(totpURI),
  })
  await browser.request("/two-factor/disable", { password: PASSWORD })
  const changed = await browser.request("/change-password", {
    currentPassword: PASSWORD,
    newPassword: NEW_PASSWORD,
  })
  expect(changed.status).toBe(200)
  await addMachine(id)
  await resetPassword(email, "third long password")

  await vi.waitFor(() => {
    const subjects = mailsTo(email).map(({ subject }) => subject)
    for (const about of [/Two-step/, /machine/, /password was changed/]) {
      expect(subjects.some((subject) => about.test(subject))).toBe(true)
    }
    expect(
      subjects.filter((subject) => /password was changed/.test(subject))
    ).toHaveLength(2)
  })
  const notices = mailsTo(email).filter(({ kind }) => kind.startsWith("notice"))
  expect(notices).toHaveLength(4)
  for (const { text } of notices) expect(text).not.toMatch(/https?:|www\./)
})

// Sizes and characters

function rawRequest(body: BodyInit, headers: Record<string, string> = {}) {
  return new Request("https://agentbag.test/api/auth/sign-in/email", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "cf-connecting-ip": newAddress(),
      ...headers,
    },
    body,
    duplex: "half",
  } as RequestInit)
}

test("a body over 64 KiB is refused by the bytes that arrive", async () => {
  const handler = createAuthHandler(auth.handler)
  // A new address each run: failed sign-ins for one address slow the next ones down.
  const email = newEmail()
  const body = (length: number) =>
    JSON.stringify({ email, password: "x".repeat(length) })
  expect((await handler(rawRequest(body(70_000)))).status).toBe(413)

  // No Content-Length, and it would never end.
  let sent = 0
  const endless = new ReadableStream({
    pull(controller) {
      sent += 1024
      controller.enqueue(new Uint8Array(1024).fill(32))
    },
  })
  expect((await handler(rawRequest(endless))).status).toBe(413)
  expect(sent).toBeLessThan(80 * 1024)

  const small = await handler(rawRequest(body(100)))
  expect(small.status).toBe(401)
})

test("names and pictures are short and free of control characters", async () => {
  const { id, browser } = await newAccount()
  const wrong = [
    { name: "n".repeat(101) },
    { name: "a\u0000b" },
    { name: "a\nb" },
    { image: `https://example.com/${"i".repeat(2_048)}` },
    { image: "https://example.com/\u0000" },
  ]
  for (const fields of wrong) {
    const update = await browser.request("/update-user", fields)
    expect(update.status).toBe(400)
    const signUp = { email: newEmail(), ...fields }
    const created = await new Browser().request("/sign-up/email", signUp)
    expect(created.status).toBe(400)
  }
  const nul = { newPassword: NEW_PASSWORD, token: "a\u0000b" }
  expect((await browser.request("/reset-password", nul)).status).toBe(400)
  const long = { email: `${"a".repeat(300)}@example.com` }
  expect((await new Browser().request("/sign-up/email", long)).status).toBe(400)

  const right = { name: "Ada \u00c9", image: "https://example.com/a.png" }
  expect((await browser.request("/update-user", right)).status).toBe(200)
  const [row] = await db.select().from(user).where(eq(user.id, id))
  expect(row).toMatchObject(right)
})

// Turnstile

test("the check must have been passed on our own site", async () => {
  let hostname = "evil.example"
  vi.stubGlobal("fetch", async () => Response.json({ success: true, hostname }))
  const handler = createAuthHandler(
    createAuth({ turnstileSecretKey: "turnstile-key", signUpOpen: true })
      .handler
  )
  const signUp = () =>
    new Browser(handler).signUp(newEmail(), { "x-captcha-response": "passed" })

  expect((await signUp()).status).toBe(403)
  hostname = "agentbag.test"
  expect((await signUp()).status).toBe(200)
})

test("closed sign-up stores nothing and sends nothing", async () => {
  const closed = createAuth({ turnstileSecretKey: null, signUpOpen: false })
  const email = newEmail()
  const answer = await new Browser(createAuthHandler(closed.handler)).signUp(
    email
  )
  expect(answer.status).toBe(400)
  await settled()
  expect(mailsTo(email)).toEqual([])
  expect(await db.select().from(user).where(eq(user.email, email))).toEqual([])
})

// Mail

test("one address gets at most three mails of a kind in an hour", async () => {
  const { email } = await newAccount()
  const fresh = newEmail()
  for (let i = 0; i < 5; i++) {
    const reset = { email }
    const asked = await new Browser().request("/request-password-reset", reset)
    expect(asked.status).toBe(200)
    expect((await new Browser().signUp(fresh)).status).toBe(200)
  }
  await settled()
  const resets = mailsTo(email).filter(({ subject }) => /Reset/.test(subject))
  expect(resets).toHaveLength(3)
  expect(mailsTo(fresh)).toHaveLength(3)
})

// Faults

test("a failing query answers 500 without detail and logs no value", async () => {
  const { email, browser } = await newAccount()
  await new Browser().request("/request-password-reset", { email })
  const token = await mailedToken(email, /Reset/)
  const cookies = browser.headers.get("cookie") ?? ""
  const sessionToken = /session_token=([^.;]+)/.exec(cookies)?.[1] ?? ""
  expect(sessionToken).not.toBe("")

  breakQueries(/"(verification|session)"/)
  const log = await logged(async () => {
    const answers = [
      await new Browser().request("/reset-password", {
        newPassword: NEW_PASSWORD,
        token,
      }),
      await browser.request("/get-session"),
    ]
    // Better Auth takes a session it cannot read for none, and says 401.
    await browser.request("/two-factor/disable", { password: PASSWORD })
    for (const answer of answers) {
      expect(answer.status).toBe(500)
      expect(await answer.json()).toEqual({
        error: {
          code: "internal",
          message: "Something went wrong on our side",
        },
      })
    }
  })

  // The cause and the SQL are there, the values are not.
  expect(log).toContain("42P01")
  expect(log).toContain('select "id", "identifier"')
  for (const secret of [token, sessionToken, NEW_PASSWORD, PASSWORD, email]) {
    expect(log).not.toContain(secret)
  }
})

// Guessing passwords

test("guessing one account's password gets slower, for everybody alike", async () => {
  const { email } = await newAccount()
  for (const address of [email, newEmail()]) {
    // Each guess from another network address, so only the account counts.
    const seconds = async () => {
      const start = performance.now()
      const answer = await new Browser().signIn(address, "wrong password")
      expect(answer.status).toBe(401)
      return (performance.now() - start) / 1000
    }
    for (let i = 0; i < 5; i++) expect(await seconds()).toBeLessThan(0.9)
    expect(await seconds()).toBeGreaterThan(0.99)
    expect(await seconds()).toBeGreaterThan(1.99)
  }

  // The right password still works, and clears the count.
  expect((await new Browser().signIn(email)).status).toBe(200)
  const start = performance.now()
  await new Browser().signIn(email, "wrong password")
  expect(performance.now() - start).toBeLessThan(900)
}, 30_000)

test("a reset clears the count of wrong passwords", async () => {
  const { email } = await newAccount()
  for (let i = 0; i < 5; i++) await new Browser().signIn(email, "wrong one")
  await resetPassword(email)
  const start = performance.now()
  expect((await new Browser().signIn(email, NEW_PASSWORD)).status).toBe(200)
  expect(performance.now() - start).toBeLessThan(900)
})

test("a stolen session cannot guess the password fast either", async () => {
  const { email, browser } = await newAccount()
  const cookie = browser.headers.get("cookie") ?? ""
  const guess = () =>
    new Browser().request(
      "/two-factor/enable",
      { password: "wrong" },
      { cookie }
    )
  for (let i = 0; i < 5; i++) expect((await guess()).status).toBe(400)
  const start = performance.now()
  await guess()
  expect(performance.now() - start).toBeGreaterThan(990)
  await forget(`password:${email}`)
})

test("no caller's password reaches the database at sign-up", async () => {
  const email = newEmail()
  const { password } = await auth.$context
  await new Browser().request("/sign-up/email", {
    email,
    name: "x",
    password: PASSWORD,
  })
  const [row] = await db
    .select({ id: user.id, hash: account.password })
    .from(account)
    .innerJoin(user, eq(user.id, account.userId))
    .where(eq(user.email, email))
  const hash = row?.hash ?? ""
  expect(await password.verify({ hash, password: PASSWORD })).toBe(false)
  await mailedToken(email, /password/)
  expect(
    await db
      .select()
      .from(verification)
      .where(eq(verification.value, row?.id ?? ""))
  ).toHaveLength(1)
  expect(
    await db
      .select()
      .from(deviceGrant)
      .where(and(eq(deviceGrant.accountId, row?.id ?? "")))
  ).toEqual([])
})
