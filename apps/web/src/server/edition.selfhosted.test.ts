import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  AddPackResponse,
  ApiError,
  ListPacksResponse,
  MeResponse,
} from "@agentbag/contract"
import { eq } from "drizzle-orm"
import { afterAll, expect, test } from "vitest"
import { accountLink } from "./auth/account-command"
import { client, db } from "./db"
import { user } from "./db/schema"
import { startJobs } from "./jobs"
import { newSlug, release, skill } from "./packs/testing"
import { packSkill, packSkillFile, screen } from "./services/skills"
import {
  addMachine,
  Browser,
  call,
  mailedToken,
  mailsTo,
  PASSWORD,
  settled,
  Tool,
} from "./testing"

afterAll(() => client.end())

const ORIGIN = "https://bag.example.com"
const context = { database: db, origin: ORIGIN }
const newEmail = () => `${randomUUID()}@example.com`

const tokenOf = (link: string) => new URL(link).searchParams.get("token") ?? ""

async function choosePassword(token: string, newPassword = PASSWORD) {
  const set = { newPassword, token }
  return (await new Browser().request("/reset-password", set)).status
}

/** An account made with the command, and a machine of it. */
async function ownAccount() {
  const email = newEmail()
  const link = await accountLink("add", email, context)
  expect(await choosePassword(tokenOf(link))).toBe(200)
  const [row] = await db.select().from(user).where(eq(user.email, email))
  if (!row) throw new Error("The account was not stored")
  return { id: row.id, email, tool: new Tool(await addMachine(row.id)) }
}

test("of sign-ups at the same moment one becomes the first account", async () => {
  // Nobody has confirmed an address yet, so nobody has the server.
  const emails = Array.from({ length: 6 }, newEmail)
  const answers = await Promise.all(
    emails.map((email) => new Browser().signUp(email))
  )
  expect(answers.map(({ status }) => status)).toEqual(emails.map(() => 200))
  await settled()
  const rows = await db.select({ email: user.email }).from(user)
  expect(rows).toHaveLength(1)
  const [last] = rows
  if (!last) throw new Error("no account")

  // A stranger who never opens the mail does not keep the owner out.
  const owner = newEmail()
  expect((await new Browser().signUp(owner)).status).toBe(200)
  await settled()
  const left = await db.select({ email: user.email }).from(user)
  expect(left).toEqual([{ email: owner }])
  // The mail of the stranger leads nowhere now.
  const old = await mailedToken(last.email, /^Set your/)
  expect(await choosePassword(old)).toBe(400)

  // Whoever runs the server has the last word: this one waits for its link.
  const email = newEmail()
  await accountLink("add", email, context)
  expect((await new Browser().signUp(newEmail())).status).toBe(400)
  expect((await new Browser().signUp(owner)).status).toBe(400)
  await db.delete(user)
})

test("sign-up is open for the first account and closed after it", async () => {
  const first = newEmail()
  expect((await new Browser().signUp(first)).status).toBe(200)
  // Its mail may be lost, so it can ask again.
  expect((await new Browser().signUp(first.toUpperCase())).status).toBe(200)
  expect(await choosePassword(await mailedToken(first, /^Set your/))).toBe(200)
  const browser = new Browser()
  expect((await browser.signIn(first)).status).toBe(200)
  expect((await browser.session())?.user.email).toBe(first)

  const second = newEmail()
  const refused = await new Browser().signUp(second)
  expect(refused.status).toBe(400)
  expect(await refused.json()).toMatchObject({
    code: "EMAIL_PASSWORD_SIGN_UP_DISABLED",
  })

  // It does not tell who has an account either.
  expect((await new Browser().signUp(first)).status).toBe(400)
  await settled()
  expect(mailsTo(second)).toEqual([])
  const stored = await db.select().from(user).where(eq(user.email, second))
  expect(stored).toEqual([])
})

test("the account command makes an account with a link that works once", async () => {
  const email = newEmail()
  const link = await accountLink("add", ` ${email.toUpperCase()} `, context)
  expect(link).toMatch(/^https:\/\/bag\.example\.com\/set-password\?token=/)
  // Nobody opened it yet, so another one can be asked for.
  await accountLink("add", email, context)

  expect((await new Browser().signIn(email)).status).toBe(401)
  expect(await choosePassword(tokenOf(link))).toBe(200)
  expect(await choosePassword(tokenOf(link))).toBe(400)
  const browser = new Browser()
  expect((await browser.signIn(email)).status).toBe(200)

  const again = accountLink("add", email, context)
  await expect(again).rejects.toThrow("Use: account reset")
  const reset = await accountLink("reset", email, context)
  expect(reset).toContain(`${ORIGIN}/reset-password?token=`)
  expect(await choosePassword(tokenOf(reset), "another password")).toBe(200)
  expect(await browser.session()).toBeNull()
  expect((await new Browser().signIn(email)).status).toBe(401)
  const signedIn = await new Browser().signIn(email, "another password")
  expect(signedIn.status).toBe(200)
})

test("the account command says what is wrong", async () => {
  const nobody = newEmail()
  await expect(accountLink("reset", nobody, context)).rejects.toThrow(
    `There is no account ${nobody}`
  )
  await expect(accountLink("add", "ada", context)).rejects.toThrow(
    "not an email address"
  )
  await expect(accountLink("remove", nobody, context)).rejects.toThrow("Usage:")

  const program = ["src/server/auth/account-command.ts", "add", "ada"]
  const env = { ...process.env, BETTER_AUTH_URL: ORIGIN }
  const run = spawnSync(process.execPath, program, { env, encoding: "utf8" })
  expect(run.status).toBe(1)
  expect(run.stderr).toContain("not an email address")
  expect(run.stderr).not.toContain("    at ")
})

test("every account has the full limits and the storage of the setting", async () => {
  const { tool } = await ownAccount()
  const answer = await call("GET", "/me", { token: tool.token })
  const { limits, machine } = MeResponse.parse(await answer.json())
  expect(limits).toMatchObject({
    maxAccountBytes: 50 * 1024 * 1024,
    bags: null,
    machines: null,
    historyDays: 365,
  })
  expect(machine.readOnly).toBe(false)
})

test("a premium pack is not listed, read or added", async () => {
  const { id, tool } = await ownAccount()
  const [paid, free] = [newSlug(), newSlug()]
  const files = { "skills/review/SKILL.md": skill("review") }
  await release({ slug: paid, tier: "paid", files })
  await release({ slug: free, files })

  const listed = await call("GET", "/packs", { token: tool.token })
  const { packs } = ListPacksResponse.parse(await listed.json())
  expect(packs.map(({ slug }) => slug)).toContain(free)
  expect(packs.map(({ slug }) => slug)).not.toContain(paid)

  const shown = await screen(id)
  const slugs = shown?.packs.map(({ slug }) => slug)
  expect(slugs).toContain(free)
  expect(slugs).not.toContain(paid)
  const wanted = { bagId: tool.bagId, slug: paid, name: "review" }
  expect(await packSkill(id, wanted)).toEqual({ status: "gone" })
  const file = await packSkillFile(id, { ...wanted, file: "SKILL.md" })
  expect(file).toEqual({ status: "gone" })
  const open = await packSkill(id, { ...wanted, slug: free })
  expect(open.status).toBe("open")

  const add = (slug: string) =>
    tool.call("POST", "/packs", { changeId: randomUUID(), slug })
  const refused = await add(paid)
  expect(refused.status).toBe(404)
  expect(ApiError.parse(await refused.json()).error.code).toBe("not_found")
  AddPackResponse.parse(await (await add(free)).json())
  expect(Object.keys(await tool.pull())).toEqual(["skills/review/SKILL.md"])
})

test("the pack publisher refuses a premium pack and passes over it", async () => {
  const folder = await mkdtemp(join(tmpdir(), "agentbag-packs-"))
  const slug = newSlug()
  const files = { "skills/review/SKILL.md": skill("review") }
  const about = {
    slug,
    name: "Strong",
    summary: "A premium pack.",
    tier: "paid",
    agents: ["claude"],
    version: "1.0.0",
    changelog: { "1.0.0": "First." },
  }
  await mkdir(join(folder, slug, "skills/review"), { recursive: true })
  await writeFile(join(folder, slug, "pack.json"), JSON.stringify(about))
  for (const [path, text] of Object.entries(files)) {
    await writeFile(join(folder, slug, path), text)
  }
  const publish = (...args: string[]) =>
    spawnSync(
      process.execPath,
      ["src/server/packs/publish.ts", "--from", folder, ...args],
      { encoding: "utf8" }
    )
  const all = publish()
  expect(all.status).toBe(0)
  expect(all.stdout).toBe(`${slug} is premium and left out\n`)
  const named = publish(slug)
  expect(named.status).toBe(1)
  expect(named.stderr).toContain("not part of a self-hosted server")
  await rm(folder, { recursive: true })
})

test("the skill catalogue asks nobody when GitHub is switched off", () => {
  const env = { ...process.env, SKILLS_FROM_GITHUB: "off" }
  const program = ["src/server/skills/publish.ts"]
  const run = spawnSync(process.execPath, program, { env, encoding: "utf8" })
  expect(run.stderr).toBe("")
  expect(run.status).toBe(0)
  expect(run.stdout).toBe(
    "SKILLS_FROM_GITHUB is off: the catalogue stays as it is\n"
  )
})

test("the only nightly job is the clean-up of old history", async () => {
  const boss = await startJobs()
  const schedules = await boss.getSchedules()
  await boss.stop({ timeout: 5000 })
  expect(schedules.map(({ name }) => name)).toEqual(["remove-unused-blobs"])
})
