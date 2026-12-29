// biome-ignore-all lint/suspicious/noTemplateCurlyInString: placeholders of the bag
import { randomUUID } from "node:crypto"
import { canonicalJson, PLAN_LIMITS } from "@agentbag/contract"
import { eq } from "drizzle-orm"
import { afterAll, describe, expect, test } from "vitest"
import { client, db } from "../db"
import { blob } from "../db/schema"
import { newAccount, newTool, sha256, type Tool } from "../testing"
import * as bagEdits from "./bagEdits"
import * as bagView from "./bagView"
import * as versions from "./versions"

afterAll(() => client.end())

const SKILL = "skills/review/SKILL.md"
const skill = (name = "review", description = "Reviews a change.") =>
  `---\nname: ${name}\ndescription: ${description}\n---\n# Review\n`
const server = (more: object = {}) =>
  JSON.stringify({ name: "db", transport: "stdio", command: "npx", ...more })
const hook = (more: object = {}) =>
  JSON.stringify({ name: "fmt", event: "stop", command: "make fmt", ...more })

/** A person at the website, who sees the bag's newest version. */
function person(accountId: string, bagId: string) {
  const edit = async () => ({
    accountId,
    bagId,
    changeId: randomUUID(),
    seenSeq: (await bagView.undoTarget(accountId, bagId)).headSeq,
  })
  return {
    edit,
    add: async (path: string, text: string) =>
      bagEdits.write(await edit(), { path, text, base: null }),
    change: async (path: string, from: string, text: string) =>
      bagEdits.write(await edit(), { path, text, base: sha256(from) }),
    removeFile: async (path: string) => bagEdits.removeFile(await edit(), path),
    removeItem: async (id: string) => bagEdits.removeItem(await edit(), id),
  }
}

async function newPerson() {
  const { account, tool } = await newTool()
  return { account, tool, website: person(account.id, tool.bagId) }
}

const headOf = async (tool: Tool) => (await tool.versions())[0]

test("a person adds, edits and removes every kind of item", async () => {
  const { account, tool, website } = await newPerson()
  await website.add(SKILL, skill())
  await website.add("skills/review/references/rules.md", "Be kind.")
  await website.add("mcp/db.json", server({ args: ["-y", "db-mcp"] }))
  await website.add("hooks/fmt.json", hook({ agents: ["claude"] }))
  await website.add("hooks/scripts/fmt.sh", "#!/bin/sh\nmake fmt\n")
  await website.add("instructions/shared.md", "Write tests.")
  await website.add("instructions/claude.md", "Use plan mode.")

  // What a machine receives, in the form that the tool writes itself.
  const files = await tool.pull()
  expect(files["mcp/db.json"]).toBe(
    canonicalJson(JSON.parse(server({ args: ["-y", "db-mcp"] })))
  )
  expect(files["instructions/claude.md"]).toBe("Use plan mode.")
  const SCRIPT = "hooks/scripts/fmt.sh"
  const { files: entries } = await tool.resolved()
  expect(entries[SCRIPT]).toMatchObject({ exec: true })
  expect(entries[SKILL]).not.toHaveProperty("exec")
  expect(await headOf(tool)).toMatchObject({
    seq: 7,
    kind: "web",
    machine: null,
    message: "Added instructions/claude.md",
  })

  await website.change(SKILL, skill(), skill("review", "Reads a change."))
  expect((await headOf(tool))?.message).toBe("Edited the skill review")
  await website.change(SCRIPT, "#!/bin/sh\nmake fmt\n", "make")
  expect((await tool.resolved()).files[SCRIPT]).toMatchObject({ exec: true })
  await website.removeFile("skills/review/references/rules.md")
  await website.removeItem("mcp/db.json")
  await website.removeItem("hooks/fmt.json")
  await website.removeItem("skills/review")
  expect((await headOf(tool))?.message).toBe("Removed the skill review")
  expect(Object.keys(await tool.pull()).sort()).toEqual([
    "hooks/scripts/fmt.sh",
    "instructions/claude.md",
    "instructions/shared.md",
  ])

  // An undo takes one back, like any other version.
  const { target } = await bagView.undoTarget(account.id, tool.bagId)
  if (target.status !== "possible") throw new Error("Nothing to undo")
  const undo = { changeId: randomUUID(), from: "version" } as const
  const author = { accountId: account.id, machineId: null }
  await versions.restore(author, tool.bagId, target.seq, undo)
  expect((await tool.pull())[SKILL]).toBe(skill("review", "Reads a change."))
})

test("another account cannot change the bag", async () => {
  const { tool, website } = await newPerson()
  await website.add(SKILL, skill())
  const mallory = person((await newAccount()).id, tool.bagId)
  const seen = { ...(await mallory.edit()), seenSeq: 1 }
  const file = { path: "instructions/shared.md", text: "x", base: null }
  for (const attempt of [
    () => bagEdits.write(seen, file),
    () => bagEdits.removeFile(seen, SKILL),
    () => bagEdits.removeItem(seen, "skills/review"),
  ]) {
    await expect(attempt()).rejects.toMatchObject({ code: "not_found" })
  }
  expect(await tool.versions()).toHaveLength(1)
})

test("nobody writes over what they have not seen", async () => {
  const { account, tool, website } = await newPerson()
  await website.add(SKILL, skill())
  const old = await website.edit()
  await tool.push({ [SKILL]: skill("review", "From a machine.") }, 1)

  // The page knows the new version, but the text was opened before it.
  await expect(website.change(SKILL, skill(), skill())).rejects.toThrow(
    "changed since you opened it"
  )
  await expect(website.add(SKILL, skill())).rejects.toThrow("already")
  const stale = { path: "instructions/shared.md", text: "x", base: null }
  await expect(bagEdits.write(old, stale)).rejects.toMatchObject({
    code: "conflict",
  })
  await expect(website.change("mcp/no.json", "x", server())).rejects.toThrow(
    "changed since"
  )
  await expect(website.removeItem("mcp/no.json")).rejects.toThrow("no longer")
  await expect(website.removeFile("mcp/no.json")).rejects.toThrow("no longer")
  expect(account.id && (await tool.versions())).toHaveLength(2)
})

test("a literal secret is refused and not stored", async () => {
  const { account, tool, website } = await newPerson()
  const token = `ghp_${"a1B2c3D4e5".repeat(4)}`
  const refused = { code: "secret_detected" }
  const attempts: [string, string][] = [
    ["mcp/db.json", server({ env: { DB_PASSWORD: "hunter2" } })],
    ["mcp/db.json", server({ env: { GITHUB_TOKEN: token } })],
    [SKILL, `${skill()}Use ${token}\n`],
    ["hooks/fmt.json", hook({ command: `curl -H "X-Key: ${token}" x.dev` })],
  ]
  for (const [path, text] of attempts) {
    await expect(website.add(path, text)).rejects.toMatchObject(refused)
  }
  expect(await tool.versions()).toEqual([])
  const stored = await db
    .select({ bytes: blob.bytes })
    .from(blob)
    .where(eq(blob.accountId, account.id))
  const texts = stored.map(({ bytes }) => Buffer.from(bytes).toString())
  expect(texts.join()).not.toContain(token)
  expect(texts.join()).not.toContain("hunter2")

  await website.add(
    "mcp/db.json",
    server({ env: { DB_PASSWORD: "${DB_PASSWORD}" } })
  )
})

describe("what the bag has no place for is refused in words", () => {
  test.each([
    ["a folder that is unknown", "notes/a.md", "x", "Use a name"],
    ["a way out of the bag", "skills/a/../../x", "x", "Use a name"],
    ["a file that is never synced", "skills/review/.env", "A=1", "never go"],
    ["a skill without its lines", SKILL, "# Review", "three dashes"],
    ["another name in it", SKILL, skill("other"), "must be review"],
    ["no description", SKILL, skill("review", ""), "Fill in the description"],
    [
      "a long description",
      SKILL,
      skill("review", "x".repeat(1_025)),
      "at most 1,024",
    ],
    ["a file without its skill", "skills/no/a.md", "x", "not in the bag"],
    ["no JSON", "mcp/db.json", "{", "not valid JSON"],
    ["no target", "mcp/db.json", '{"name":"db"}', "needs a name"],
    ["another server name", "mcp/a.json", server(), "the same name"],
    [
      "another kind of address",
      "mcp/db.json",
      server({ transport: "http", url: "file:///etc/passwd" }),
      "must start with https",
    ],
    [
      "an event that is unknown",
      "hooks/fmt.json",
      hook({ event: "x" }),
      "event",
    ],
    ["another hook name", "hooks/a.json", hook(), "the same name"],
    ["an agent that is unknown", "instructions/clippy.md", "x", "No agent"],
    ["a new memory", "memory/project/a.md", "x", "from elsewhere"],
  ])("%s", async (_, path, text, reason) => {
    const { tool, website } = await newPerson()
    const attempt = website.add(path, text)
    await expect(attempt).rejects.toBeInstanceOf(bagEdits.EditRefused)
    await expect(attempt).rejects.toThrow(reason)
    expect(await tool.versions()).toEqual([])
  })
})

test("names are taken once, and a skill keeps its main file", async () => {
  const { tool, website } = await newPerson()
  await website.add("mcp/db.json", server())
  await tool.push({ "mcp/other.json": server({ name: "docs" }) }, 1)
  await expect(
    website.add("mcp/docs.json", server({ name: "docs" }))
  ).rejects.toThrow("Another server in the bag is called docs")
  await website.add(SKILL, skill())
  await expect(website.removeFile(SKILL)).rejects.toThrow("whole skill")
})

test("the limits of the bag and of the plan hold", async () => {
  const { account, website } = await newPerson()
  const large = "x".repeat(600 * 1024)
  await expect(
    website.add("instructions/shared.md", large)
  ).rejects.toMatchObject({ code: "too_large" })
  await website.add("instructions/shared.md", "x")
  await db
    .update(blob)
    .set({ size: PLAN_LIMITS.free.maxAccountBytes })
    .where(eq(blob.accountId, account.id))
  await expect(
    website.add("instructions/claude.md", "y")
  ).rejects.toMatchObject({ code: "storage_full" })
})
