import { randomUUID } from "node:crypto"
import {
  AddPackResponse,
  ApiError,
  ListPacksResponse,
  RemovePackResponse,
} from "@agentbag/contract"
import { eq } from "drizzle-orm"
import { afterAll, expect, test } from "vitest"
import { client, db } from "../../db"
import { membership } from "../../db/schema"
import { newSlug, release, skill } from "../../packs/testing"
import * as versions from "../../services/versions"
import {
  addMachine,
  call,
  endPro,
  goPro,
  newTool,
  sha256,
  Tool,
} from "../../testing"

afterAll(() => client.end())

const SKILL = "skills/review/SKILL.md"
const NOTES = "skills/review/notes.md"
const MINE = "instructions/shared.md"

const tryAdd = (tool: Tool, slug: string, body: object = {}) =>
  tool.call("POST", "/packs", { changeId: randomUUID(), slug, ...body })

async function add(tool: Tool, slug: string, body?: object) {
  const response = await tryAdd(tool, slug, body)
  expect(response.status).toBe(200)
  return AddPackResponse.parse(await response.json())
}

const tryRemove = (tool: Tool, slug: string, changeId: string = randomUUID()) =>
  tool.call("DELETE", `/packs/${slug}?changeId=${changeId}`)

async function remove(tool: Tool, slug: string, changeId?: string) {
  const response = await tryRemove(tool, slug, changeId)
  expect(response.status).toBe(200)
  return RemovePackResponse.parse(await response.json())
}

async function refusal(answer: Promise<Response>) {
  const response = await answer
  const { error } = ApiError.parse(await response.json())
  return [response.status, error.code]
}

/** The packs of a bag with the releases it receives. */
async function releasesIn(tool: Tool) {
  const { packs } = await tool.resolved()
  return packs.map(({ slug, version }) => `${slug} ${version}`)
}

async function skippedIn(tool: Tool) {
  return (await tool.resolved()).skipped
}

/** Pro ends, as billing writes it. */
async function stopPro(accountId: string, proEndedAt = new Date()) {
  await endPro(accountId)
  await db
    .update(membership)
    .set({ proEndedAt })
    .where(eq(membership.accountId, accountId))
}

const files = (version: string) => ({
  [SKILL]: skill("review", `Review ${version}`),
  [NOTES]: `Notes ${version}`,
})

test("the catalogue lists the latest release of each pack", async () => {
  const [free, paid] = [newSlug(), newSlug()]
  await release({ slug: free, files: files("1") })
  await release({ slug: free, version: "1.1.0", files: files("2") })
  await release({ slug: paid, tier: "paid", files: files("1") })
  const { account, tool } = await newTool()
  const list = async () => {
    const response = await call("GET", "/packs", { token: tool.token })
    expect(response.status).toBe(200)
    return ListPacksResponse.parse(await response.json()).packs
  }

  const packs = await list()
  expect(packs).toContainEqual({
    slug: free,
    name: "Test pack",
    summary: "A pack of a test.",
    tier: "free",
    agents: ["claude", "codex", "copilot"],
    latestVersion: "1.1.0",
    changelog: "What is new in 1.1.0",
    canAdd: true,
  })
  const slugsOf = (list: { slug: string }[]) => list.map(({ slug }) => slug)
  expect(new Set(slugsOf(packs)).size).toBe(packs.length)
  const mayAddPaid = expect.objectContaining({ slug: paid, canAdd: true })
  expect(packs).not.toContainEqual(mayAddPaid)
  await goPro(account.id)
  expect(await list()).toContainEqual(mayAddPaid)
  expect(await refusal(call("GET", "/packs"))).toEqual([401, "unauthorized"])
})

test("a pack is added under the user's own files, and undo takes it out", async () => {
  const { tool } = await newTool()
  const slug = newSlug()
  await release({ slug, files: files("1") })
  await tool.push({ [MINE]: "mine", [NOTES]: "my notes" }, 0)
  const changeId = randomUUID()

  const added = await add(tool, slug, { changeId })
  expect(added.seq).toBe(2)
  expect(await add(tool, slug, { changeId })).toEqual(added)
  expect(await tool.pull()).toEqual({
    [SKILL]: files("1")[SKILL],
    [NOTES]: "my notes",
    [MINE]: "mine",
  })
  expect((await tool.resolved()).files[SKILL]).toMatchObject({ source: slug })
  expect((await tool.versions())[0]).toMatchObject({
    seq: 2,
    kind: "pack",
    machine: { id: tool.machineId },
  })

  await tool.restore(1)
  expect(await tool.pull()).toEqual({ [MINE]: "mine", [NOTES]: "my notes" })
  await tool.restore(2)
  expect(await releasesIn(tool)).toEqual([`${slug} 1.0.0`])

  const removal = randomUUID()
  const removed = await remove(tool, slug, removal)
  expect(removed.seq).toBe(5)
  expect(await remove(tool, slug, removal)).toEqual(removed)
  expect(await tool.pull()).toEqual({ [MINE]: "mine", [NOTES]: "my notes" })
  expect(await refusal(tryRemove(tool, slug))).toEqual([404, "not_found"])
})

test("a pinned pack stays while another bag follows the latest", async () => {
  const { account, tool: pinned } = await newTool()
  const { tool: latest } = await newTool()
  const [slug, other] = [newSlug(), newSlug()]
  await release({ slug, files: files("1") })
  await release({ slug: other, files: { "hooks/scripts/a.sh": "a" } })
  await add(pinned, slug, { pin: "1.0.0" })
  await add(pinned, other)
  await add(latest, slug)
  await release({ slug, version: "2.0.0", files: files("2") })

  expect(await pinned.pull()).toMatchObject(files("1"))
  expect(await latest.pull()).toEqual(files("2"))

  // The website has no machine. A pack keeps its place in the list.
  const author = { accountId: account.id, machineId: null }
  const change = { changeId: randomUUID(), slug }
  expect(await versions.addPack(author, pinned.bagId, change)).toMatchObject({
    seq: 3,
    created: true,
  })
  expect(await releasesIn(pinned)).toEqual([`${slug} 2.0.0`, `${other} 1.0.0`])
  // The same again changes nothing.
  expect((await add(pinned, slug)).seq).toBe(3)
  expect(await refusal(tryAdd(pinned, slug, { pin: "9.0.0" }))).toEqual([
    404,
    "not_found",
  ])
  expect(await refusal(tryAdd(pinned, newSlug()))).toEqual([404, "not_found"])
})

test("a user's edit covers a pack's file until it is reset", async () => {
  const { tool } = await newTool()
  const slug = newSlug()
  await release({ slug, files: files("1") })
  await add(tool, slug)
  await tool.push({ [NOTES]: "mine", [SKILL]: null }, 1)
  await release({ slug, version: "1.0.1", files: files("2") })

  // The edit and the deletion both survive a release.
  expect(await tool.pull()).toEqual({ [NOTES]: "mine" })

  const reset = [
    { path: NOTES, op: "reset" as const },
    { path: SKILL, op: "reset" as const },
  ]
  expect((await tool.send(reset, 2)).status).toBe(200)
  expect(await tool.pull()).toEqual(files("2"))
})

test("a paid pack needs Pro and stays at its last release after it", async () => {
  const { account, tool } = await newTool()
  const slug = newSlug()
  const paid = { slug, tier: "paid" as const }
  await release({ ...paid, files: files("1") })
  expect(await refusal(tryAdd(tool, slug))).toEqual([403, "forbidden_plan"])
  expect(await tool.versions()).toEqual([])

  await goPro(account.id)
  await add(tool, slug)
  await release({ ...paid, version: "1.1.0", files: files("2") })
  expect(await tool.pull()).toEqual(files("2"))

  await stopPro(account.id)
  await release({ ...paid, version: "1.2.0", files: files("3") })
  await release({ ...paid, version: "1.3.0", files: files("4") })
  expect(await releasesIn(tool)).toEqual([`${slug} 1.1.0`])
  expect(await tool.pull()).toEqual(files("2"))
  // Pushes go on, and the pack cannot be moved to a newer release.
  await tool.push({ [MINE]: "mine" }, 1)
  const pin = tryAdd(tool, slug, { pin: "1.3.0" })
  expect(await refusal(pin)).toEqual([403, "forbidden_plan"])

  await goPro(account.id)
  expect(await tool.pull()).toEqual({ ...files("4"), [MINE]: "mine" })

  await stopPro(account.id)
  await remove(tool, slug)
  expect(await tool.pull()).toEqual({ [MINE]: "mine" })
})

test("a paid pack newer than the end of Pro keeps its first release", async () => {
  const { account, tool } = await newTool()
  const slug = newSlug()
  await goPro(account.id)
  await release({ slug, tier: "paid", files: files("1") })
  await add(tool, slug)
  // Billing heard late that Pro had ended.
  await stopPro(account.id, new Date(Date.now() - 60 * 60 * 1000))
  await release({ slug, tier: "paid", version: "1.1.0", files: files("2") })
  expect(await tool.pull()).toEqual(files("1"))
})

test("a free pack goes on after Pro ended", async () => {
  const { account, tool } = await newTool()
  const slug = newSlug()
  await release({ slug, files: files("1") })
  await goPro(account.id)
  await add(tool, slug)
  await stopPro(account.id)
  await release({ slug, version: "1.1.0", files: files("2") })
  expect(await releasesIn(tool)).toEqual([`${slug} 1.1.0`])
})

test("a pack's path that collides is left out, and pushes go on", async () => {
  const { tool } = await newTool()
  const [one, two] = [newSlug(), newSlug()]
  const run = "hooks/scripts/run"
  await release({
    slug: one,
    files: { ...files("1"), "hooks/scripts/lint/a.sh": "one" },
  })
  await release({
    slug: two,
    files: {
      [`${run}/a.sh`]: "two",
      "hooks/scripts/Lint/b.sh": "two",
      "skills/other/SKILL.md": skill("other"),
    },
  })
  await add(tool, one)
  await add(tool, two)
  await tool.push({ [run]: "mine", "skills/Review/more.md": "mine" }, 2)

  expect(Object.keys(await tool.pull()).sort()).toEqual([
    "hooks/scripts/lint/a.sh",
    run,
    "skills/Review/more.md",
    "skills/other/SKILL.md",
  ])
  const skipped = await skippedIn(tool)
  expect(skipped).toHaveLength(4)
  expect(skipped).toEqual(
    expect.arrayContaining([
      { path: SKILL, reason: "case", source: one },
      { path: NOTES, reason: "case", source: one },
      { path: `${run}/a.sh`, reason: "file-and-folder", source: two },
      { path: "hooks/scripts/Lint/b.sh", reason: "case", source: two },
    ])
  )

  // The bag's own paths still may not collide with each other.
  await tool.upload("x")
  const wrong = tool.send(tool.changes({ "skills/review/x.md": "x" }), 3)
  expect(await refusal(wrong)).toEqual([409, "path_collision"])
  await tool.push({ [run]: null, "skills/Review/more.md": null }, 3)
  expect(await skippedIn(tool)).toEqual([
    { path: "hooks/scripts/Lint/b.sh", reason: "case", source: two },
  ])
  expect(await tool.pull()).toMatchObject(files("1"))
})

test("a pack's file can be renamed to another letter case", async () => {
  const { tool } = await newTool()
  const slug = newSlug()
  await release({ slug, files: files("1") })
  await add(tool, slug)

  const renamed = "skills/review/Notes.md"
  await tool.push({ [NOTES]: null, [renamed]: "Notes 1" }, 1)
  const expected = { [SKILL]: files("1")[SKILL], [renamed]: "Notes 1" }
  expect(await tool.pull()).toEqual(expected)
  expect(await skippedIn(tool)).toEqual([])
  // Another push does not trip over the marker.
  await tool.push({ [MINE]: "mine" }, 2)
  expect(await tool.pull()).toEqual({ ...expected, [MINE]: "mine" })
})

test("packs are changed only in one's own writable bag", async () => {
  const { account, tool } = await newTool()
  const slug = newSlug()
  await release({ slug, files: files("1") })
  await add(tool, slug)

  const intruder = (await newTool()).tool.on(tool.bagId)
  const guest = new Tool({ ...tool, token: sha256("no such token") })
  for (const [as, answer] of [
    [intruder, [404, "not_found"]],
    [guest, [401, "unauthorized"]],
  ] as const) {
    expect(await refusal(tryAdd(as, slug))).toEqual(answer)
    expect(await refusal(tryRemove(as, slug))).toEqual(answer)
  }

  // The first machine is the one used longest ago.
  await goPro(account.id)
  await addMachine(account.id)
  await addMachine(account.id)
  await stopPro(account.id)
  const readOnly = [403, "forbidden_plan"]
  expect(await refusal(tryAdd(tool, slug))).toEqual(readOnly)
  expect(await refusal(tryRemove(tool, slug))).toEqual(readOnly)
  expect(await tool.versions()).toHaveLength(1)
  expect(await releasesIn(tool)).toEqual([`${slug} 1.0.0`])
})

test("on Free a restore does not bring a removed paid pack back", async () => {
  const { account, tool } = await newTool()
  const [paid, kept, free] = [newSlug(), newSlug(), newSlug()]
  await release({ slug: paid, tier: "paid", files: files("1") })
  const script = (name: string) => ({ [`hooks/scripts/${name}`]: name })
  await release({ slug: kept, tier: "paid", files: script("kept") })
  await release({ slug: free, files: script("free") })
  await goPro(account.id)
  await tool.push({ [MINE]: "mine" }, 0)
  await add(tool, kept)
  await add(tool, paid)
  await add(tool, free)
  await stopPro(account.id)
  await remove(tool, paid)
  await remove(tool, free)

  expect((await tool.restore(4)).seq).toBe(7)
  expect(await releasesIn(tool)).toEqual([`${kept} 1.0.0`, `${free} 1.0.0`])
  const [head] = await tool.versions("?limit=1")
  expect(head).toMatchObject({ kind: "undo", restoredSeq: 4 })
  expect(head?.message).toContain(paid)
  expect(head?.message).not.toContain(kept)

  // Even when nothing else differs, so that the next undo goes on from there.
  expect((await tool.restore(4)).seq).toBe(8)

  await goPro(account.id)
  await tool.restore(4)
  expect(await releasesIn(tool)).toHaveLength(3)
  const [restored] = await tool.versions("?limit=1")
  expect(restored?.message).toBeNull()
})

test("a restore on Free says which paid packs it takes out or leaves out", async () => {
  const { account, tool } = await newTool()
  const [paid, free] = [newSlug(), newSlug()]
  await release({ slug: paid, tier: "paid", files: files("1") })
  await release({ slug: free, files: { "hooks/scripts/free": "free" } })
  await goPro(account.id)
  await tool.push({ [MINE]: "mine" }, 0)
  await add(tool, paid)
  await add(tool, free)
  const { bagId } = tool
  const lostBy = (seq: number) => versions.lostByRestore(account.id, bagId, seq)
  // On Pro it can be added again.
  expect(await lostBy(1)).toEqual([])

  await stopPro(account.id)
  expect(await lostBy(1)).toEqual([paid])
  expect(await lostBy(2)).toEqual([])
  const other = await newTool()
  await expect(
    versions.lostByRestore(other.account.id, bagId, 1)
  ).rejects.toMatchObject({ code: "not_found" })

  const author = { accountId: account.id, machineId: null }
  const restore = (seq: number) =>
    versions.restore(author, bagId, seq, {
      changeId: randomUUID(),
      from: "version",
    })
  expect(await restore(1)).toMatchObject({ seq: 4, leftOut: [] })
  expect(await restore(3)).toMatchObject({ seq: 5, leftOut: [paid] })
  expect(await releasesIn(tool)).toEqual([`${free} 1.0.0`])
})
