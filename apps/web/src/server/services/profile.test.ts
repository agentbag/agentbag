import { randomUUID } from "node:crypto"
import { afterAll, expect, test, vi } from "vitest"
import { client, db } from "../db"
import { blob } from "../db/schema"
import { newSlug, release, skill } from "../packs/testing"
import { entryOf, newAccount, newTool, type Tool } from "../testing"
import * as bags from "./bags"
import * as bagView from "./bagView"
import * as profile from "./profile"
import * as versions from "./versions"

afterAll(() => client.end())

const newHandle = () => `ada-${randomUUID().slice(0, 12)}`
const SKILL = "skills/review/SKILL.md"

async function firstBag(accountId: string) {
  const [first] = await bags.list(accountId)
  if (!first) throw new Error("The account has no bag")
  return first.id
}

test("a public bag shows names and descriptions, and nothing else", async () => {
  const { account, tool } = await newTool()
  const { seq } = await tool.push(
    {
      [SKILL]: skill("review", "The body of the skill."),
      "skills/review/notes.md": "A private note.",
      "instructions/shared.md": "Private instructions.",
      "memory/project/notes.md": "Private memory.",
      "hooks/format.json": JSON.stringify({
        name: "format",
        event: "stop",
        command: "private-command",
      }),
      "mcp/github.json": JSON.stringify({
        name: "github",
        transport: "stdio",
        command: "private-program",
        args: ["--private-flag"],
        // biome-ignore lint/suspicious/noTemplateCurlyInString: a placeholder of the bag
        env: { TOKEN: "${PRIVATE_TOKEN}" },
      }),
    },
    0
  )
  const slug = newSlug()
  const kept = "skills/from-pack/SKILL.md"
  const removed = "skills/not-wanted/SKILL.md"
  await release({
    slug,
    files: {
      [kept]: skill("from-pack"),
      [removed]: skill("not-wanted"),
    },
  })
  const website = { accountId: account.id, machineId: null }
  await versions.addPack(website, tool.bagId, { changeId: randomUUID(), slug })
  await tool.push({ [removed]: null }, seq + 1)

  const handle = newHandle()
  await profile.save(account.id, { handle, bagId: tool.bagId })

  const shown = await profile.publicProfile(handle)
  expect(shown).toEqual({
    handle,
    skills: [
      {
        name: "from-pack",
        description: "Use when a test needs from-pack.",
        pack: "Test pack",
      },
      {
        name: "review",
        description: "Use when a test needs review.",
        pack: null,
      },
    ],
    moreSkills: 0,
    packs: [{ slug, name: "Test pack" }],
    mcpServers: [{ name: "github" }],
    moreMcpServers: 0,
  })
  expect(JSON.stringify(shown)).not.toMatch(/private/i)
  expect(await profile.preview(account.id, tool.bagId)).toEqual({
    skills: shown?.skills,
    moreSkills: 0,
    packs: shown?.packs,
    mcpServers: shown?.mcpServers,
    moreMcpServers: 0,
  })
})

/** Many own skills and servers, stored without an upload for each. */
async function fill(accountId: string, tool: Tool) {
  const number = (index: number) => String(index).padStart(3, "0")
  const files: Record<string, string> = {}
  for (let index = 0; index < 500; index++) {
    const name = `skill-${number(index)}`
    files[`skills/${name}/SKILL.md`] = skill(name)
  }
  for (let index = 0; index < 40; index++) {
    const name = `server-${number(index)}`
    const url = "https://mcp.example.com/"
    files[`mcp/${name}.json`] = JSON.stringify({ name, transport: "http", url })
  }
  const texts = Object.values(files)
  await db.insert(blob).values(
    texts.map((text) => ({
      accountId,
      ...entryOf(text),
      bytes: Buffer.from(text),
    }))
  )
  expect((await tool.send(tool.changes(files), 0)).status).toBe(200)
}

test("a big bag lists its first skills, and is read once a minute", async () => {
  const { account, tool } = await newTool()
  await fill(account.id, tool)
  const handle = newHandle()
  await profile.save(account.id, { handle, bagId: tool.bagId })
  const readsHead = vi.spyOn(bags, "headOf")
  const readsTexts = vi.spyOn(bagView, "groupsOf")

  try {
    // Visitors who come at once share one reading.
    const [shown, same] = await Promise.all([
      profile.publicProfile(handle),
      profile.publicProfile(handle),
    ])
    expect(same).toEqual(shown)
    expect(shown).toMatchObject({ moreSkills: 440, moreMcpServers: 10 })
    expect(shown?.skills).toHaveLength(60)
    expect(shown?.skills[59]).toEqual({
      name: "skill-059",
      description: "Use when a test needs skill-059.",
      pack: null,
    })
    expect(shown?.mcpServers).toHaveLength(30)
    expect(readsTexts.mock.calls.map(([, files]) => files.length)).toEqual([90])

    expect(await profile.publicProfile(handle)).toEqual(shown)
    expect(readsHead).toHaveBeenCalledTimes(1)

    // The owner's own view is always read anew.
    await profile.preview(account.id, tool.bagId)
    expect(readsHead).toHaveBeenCalledTimes(2)

    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61_000 })
    await profile.publicProfile(handle)
    expect(readsHead).toHaveBeenCalledTimes(3)
  } finally {
    vi.useRealTimers()
    readsHead.mockRestore()
    readsTexts.mockRestore()
  }
})

test("a public page follows its owner's changes at once", async () => {
  const { account, tool } = await newTool()
  const names = async (of: string) =>
    (await profile.publicProfile(of))?.skills.map(({ name }) => name)
  const { seq } = await tool.push({ [SKILL]: skill("review") }, 0)
  const handle = newHandle()
  await profile.save(account.id, { handle, bagId: tool.bagId })
  expect(await names(handle)).toEqual(["review"])

  await tool.push({ [SKILL]: null }, seq)
  expect(await names(handle)).toEqual([])

  await profile.save(account.id, { handle, bagId: null })
  expect(await profile.publicProfile(handle)).toBeNull()

  // Whoever takes the name next shows nothing of the owner before.
  await tool.push({ [SKILL]: skill("review") }, seq + 1)
  await profile.save(account.id, { handle, bagId: tool.bagId })
  expect(await names(handle)).toEqual(["review"])
  await profile.save(account.id, { handle: newHandle(), bagId: tool.bagId })
  const next = await newAccount()
  await profile.save(next.id, { handle, bagId: await firstBag(next.id) })
  expect(await names(handle)).toEqual([])
})

test("nothing is public until a bag is chosen", async () => {
  const { id } = await newAccount()
  expect(await profile.get(id)).toEqual({ handle: null, bagId: null })
  const handle = newHandle()
  expect(await profile.publicProfile(handle)).toBeNull()

  await profile.save(id, { handle, bagId: null })
  expect(await profile.get(id)).toEqual({ handle, bagId: null })
  expect(await profile.publicProfile(handle)).toBeNull()

  const bagId = await firstBag(id)
  await profile.save(id, { handle, bagId })
  expect(await profile.publicProfile(handle)).toEqual({
    handle,
    skills: [],
    moreSkills: 0,
    packs: [],
    mcpServers: [],
    moreMcpServers: 0,
  })

  await profile.save(id, { handle, bagId: null })
  expect(await profile.publicProfile(handle)).toBeNull()
})

test("an old handle stops working and can be taken by somebody else", async () => {
  const [ada, bob] = [await newAccount(), await newAccount()]
  const [old, now] = [newHandle(), newHandle()]
  const bagId = await firstBag(ada.id)
  await profile.save(ada.id, { handle: old, bagId })
  await profile.save(ada.id, { handle: now, bagId })
  expect(await profile.publicProfile(old)).toBeNull()
  expect(await profile.publicProfile(now)).not.toBeNull()
  expect(await profile.save(bob.id, { handle: old, bagId: null })).toEqual({
    status: "saved",
  })
})

test("of accounts that want a handle at once, one gets it", async () => {
  const accounts = await Promise.all(Array.from({ length: 5 }, newAccount))
  const handle = newHandle()
  const answers = await Promise.all(
    accounts.map(({ id }) => profile.save(id, { handle, bagId: null }))
  )
  expect(answers.filter(({ status }) => status === "saved")).toHaveLength(1)
  expect(answers.filter(({ status }) => status === "refused")).toEqual(
    Array(4).fill({ status: "refused", message: "This name is taken." })
  )
  const owners = await Promise.all(accounts.map(({ id }) => profile.get(id)))
  expect(owners.filter((each) => each.handle === handle)).toHaveLength(1)
})

test("a reserved name and a wrong one are refused with the reason", async () => {
  const { id } = await newAccount()
  const save = (handle: string) => profile.save(id, { handle, bagId: null })
  expect(await save("pricing")).toEqual({
    status: "refused",
    message: "This name is reserved.",
  })
  expect(await save("ab")).toMatchObject({ status: "refused" })
  expect(await profile.get(id)).toEqual({ handle: null, bagId: null })
})

test("an account changes only its own page and shows only its own bag", async () => {
  const [ada, bob] = [await newAccount(), await newAccount()]
  const handle = newHandle()
  const bagId = await firstBag(ada.id)
  await profile.save(ada.id, { handle, bagId })

  expect(await profile.save(bob.id, { handle, bagId: null })).toMatchObject({
    status: "refused",
  })
  await expect(
    profile.save(bob.id, { handle: newHandle(), bagId })
  ).rejects.toMatchObject({ code: "not_found" })
  await expect(profile.preview(bob.id, bagId)).rejects.toMatchObject({
    code: "not_found",
  })
  expect(await profile.get(ada.id)).toEqual({ handle, bagId })
  expect(await profile.get(bob.id)).toEqual({ handle: null, bagId: null })
})
