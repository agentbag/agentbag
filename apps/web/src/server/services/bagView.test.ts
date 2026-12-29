import { randomUUID } from "node:crypto"
import type { Manifest } from "@agentbag/contract"
import { eq } from "drizzle-orm"
import { afterAll, expect, test } from "vitest"
import { skillDescription } from "@/lib/front-matter"
import { client, db } from "../db"
import { pack, packBlob, packRelease } from "../db/schema"
import { addMachine, entryOf, newTool, sha256, Tool } from "../testing"
import * as bagView from "./bagView"
import * as machines from "./machines"
import * as versions from "./versions"

afterAll(() => client.end())

const SKILL = "skills/review/SKILL.md"
const skill = (description: string) =>
  `---\nname: review\ndescription: ${description}\n---\n# Review\n`

/** Puts a new pack with these files into the list of a bag. */
async function givePack(
  accountId: string,
  bagId: string,
  files: Record<string, string>
) {
  const slug = `pack-${randomUUID().slice(0, 8)}`
  await db
    .insert(pack)
    .values({ slug, name: "Design", summary: "", tier: "free", agents: [] })
  await release(slug, "1.0.0", files)
  const website = { accountId, machineId: null }
  await versions.addPack(website, bagId, { changeId: randomUUID(), slug })
  return slug
}

async function release(
  slug: string,
  version: string,
  files: Record<string, string>
) {
  const [row] = await db
    .select({ id: pack.id })
    .from(pack)
    .where(eq(pack.slug, slug))
  const manifest: Manifest = {}
  for (const [path, text] of Object.entries(files)) {
    manifest[path] = entryOf(text)
    await db
      .insert(packBlob)
      .values({ ...entryOf(text), bytes: Buffer.from(text) })
      .onConflictDoNothing()
  }
  await db
    .insert(packRelease)
    .values({ packId: row?.id ?? "", version, manifest, changelog: "" })
}

test("the contents are grouped, with what each item says about itself", async () => {
  const { account, tool } = await newTool()
  await tool.push(
    {
      [SKILL]: skill("Reviews a change."),
      "skills/review/references/rules.md": "Be kind.",
      "instructions/shared.md": "Write tests.",
      "instructions/claude.md": "Use plan mode.",
      "mcp/github.json": JSON.stringify({
        name: "github",
        transport: "http",
        url: "https://api.example.com/mcp",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: a placeholder of the bag
        headers: { Authorization: "Bearer ${GITHUB_TOKEN}" },
      }),
      "hooks/format.json": JSON.stringify({
        name: "format",
        event: "post-tool-use",
        command: "prettier --write .",
        agents: ["claude", "codex"],
      }),
      "hooks/broken.json": "{",
    },
    0
  )
  const screen = await bagView.screen(account.id)
  const groups = Object.fromEntries(
    (screen?.groups ?? []).map(({ kind, items }) => [kind, items])
  )
  expect(Object.keys(groups)).toEqual([
    "skills",
    "instructions",
    "mcp",
    "hooks",
  ])
  expect(groups.skills).toMatchObject([
    {
      id: "skills/review",
      title: "review",
      description: "Reviews a change.",
      files: [
        { name: "SKILL.md", state: "own", pack: null },
        { name: "references/rules.md" },
      ],
    },
  ])
  expect(groups.instructions?.map(({ title }) => title)).toEqual([
    "Claude Code",
    "Shared",
  ])
  expect(groups.mcp).toMatchObject([
    {
      title: "github",
      facts: ["http"],
      code: "https://api.example.com/mcp",
      needs: ["GITHUB_TOKEN"],
    },
  ])
  expect(groups.hooks).toMatchObject([
    { title: "broken", description: "This file cannot be read." },
    {
      title: "format",
      facts: ["After a tool runs", "Claude Code, Codex"],
      code: "prettier --write .",
    },
  ])
  expect(screen).toMatchObject({
    head: { seq: 1, author: { type: "machine", name: "laptop" } },
    undo: { status: "first" },
    machines: [{ name: "laptop" }],
  })
})

test("a pack's files are told from the ones the bag changed", async () => {
  const { account, tool } = await newTool()
  await tool.push({ "instructions/shared.md": "Mine" }, 0)
  await givePack(account.id, tool.bagId, {
    [SKILL]: skill("The pack's."),
    "skills/review/a.md": "a",
    "skills/review/b.md": "b",
  })
  await tool.push({ [SKILL]: skill("My own."), "skills/review/b.md": null }, 2)
  const screen = await bagView.screen(account.id)
  const [item] = screen?.groups[0]?.items ?? []
  expect(item?.description).toBe("My own.")
  expect(
    item?.files.map(({ name, state, pack }) => [name, state, pack])
  ).toEqual([
    ["SKILL.md", "changed", "Design"],
    ["a.md", "pack", "Design"],
    ["b.md", "removed", "Design"],
  ])
  expect(
    await bagView.file(account.id, tool.bagId, "skills/review/b.md")
  ).toEqual({ status: "text", text: "b", cut: false, sha256: sha256("b") })

  const version = await bagView.version(account.id, tool.bagId, 3)
  expect(version?.files).toEqual([
    { path: SKILL, status: "changed", restore: { status: "current" } },
    {
      path: "skills/review/b.md",
      status: "removed",
      restore: { status: "possible", seq: 2 },
    },
  ])
  const change = await bagView.fileChange(
    account.id,
    tool.bagId,
    3,
    SKILL,
    "parent"
  )
  expect(change).toMatchObject({
    patch: expect.stringContaining(
      "-description: The pack's.\n+description: My own."
    ),
  })
})

test("history tells each version's change, its conflicts and where undo leads", async () => {
  const { account, tool } = await newTool()
  const other = new Tool(await addMachine(account.id, { name: "desktop" }))
  await tool.push({ [SKILL]: "one\ntwo\n", "skills/review/x.bin": "\0" }, 0)
  await tool.push({ [SKILL]: "one\n2\n" }, 1)
  await other.push({ [SKILL]: "one\nzwei\n" }, 1)

  const { versions, next } = await bagView.history(account.id, tool.bagId)
  expect(next).toBeNull()
  expect(
    versions.map((each) => [each.seq, each.fileCount, each.conflictCount])
  ).toEqual([
    [3, 1, 1],
    [2, 1, 0],
    [1, 2, 0],
  ])
  const third = await bagView.version(account.id, tool.bagId, 3)
  expect(third).toMatchObject({
    isCurrent: true,
    conflicts: [{ path: SKILL, winner: "incoming", restored: false }],
  })
  const other2 = await bagView.fileChange(
    account.id,
    tool.bagId,
    3,
    SKILL,
    "replaced"
  )
  expect(other2).toMatchObject({
    patch: expect.stringContaining("-zwei\n+2"),
  })
  expect(
    await bagView.fileChange(
      account.id,
      tool.bagId,
      1,
      "skills/review/x.bin",
      "parent"
    )
  ).toEqual({ status: "binary", before: null, after: 1 })

  const target = async () =>
    (await bagView.undoTarget(account.id, tool.bagId)).target
  expect(await target()).toEqual({ status: "possible", seq: 2 })
  await tool.restore(2)
  expect(await target()).toEqual({ status: "possible", seq: 1 })
  await tool.restore(1)
  expect(await target()).toEqual({ status: "first" })

  // A sync by a machine that was removed does not become the website's.
  await machines.remove(account.id, other.machineId)
  const later = await bagView.history(account.id, tool.bagId)
  expect(later.versions[2]?.author).toEqual({ type: "removed-machine" })
})

test("undo steps over versions that hold the same as the head", async () => {
  const { account, tool } = await newTool()
  await tool.push({ [SKILL]: "one" }, 0)
  await tool.push({ [SKILL]: "two" }, 1)
  // Version 3 records only a conflict: the files stay as they were.
  await client`
    insert into bag_version (bag_id, account_id, seq, tag, manifest, packs, kind, conflicts)
    select bag_id, account_id, 3, tag, manifest, packs, kind, conflicts
    from bag_version where bag_id = ${tool.bagId} and seq = 2`
  await client`update bag set head_seq = 3 where id = ${tool.bagId}`
  const undo = () => bagView.undoTarget(account.id, tool.bagId)
  expect(await undo()).toEqual({
    headSeq: 3,
    target: { status: "possible", seq: 1 },
  })
  await client`
    update bag_version set tag = (
      select tag from bag_version where bag_id = ${tool.bagId} and seq = 3
    ) where bag_id = ${tool.bagId}`
  expect(await undo()).toEqual({ headSeq: 3, target: { status: "first" } })
})

test("history goes on after a short page, until the first version", async () => {
  const { account, tool } = await newTool()
  for (const seq of [0, 1, 2]) await tool.push({ [SKILL]: `v${seq}` }, seq)
  // Conflicts too big to share a page with another version's.
  const path = "x".repeat(1_500_000)
  await client`
    update bag_version set conflicts = ${`[{"path":"${path}"}]`}::text::jsonb
    where bag_id = ${tool.bagId}`
  const seen: number[] = []
  let before: number | undefined
  for (;;) {
    const page = await bagView.history(account.id, tool.bagId, before)
    seen.push(...page.versions.map(({ seq }) => seq))
    expect(page.versions).toHaveLength(1)
    if (page.next === null) break
    before = page.next
  }
  expect(seen).toEqual([3, 2, 1])
})

test("a pack's file that clashes with an own one is named", async () => {
  const { account, tool } = await newTool()
  await tool.push({ [SKILL]: "mine" }, 0)
  await givePack(account.id, tool.bagId, { "skills/Review/SKILL.md": "theirs" })
  const screen = await bagView.screen(account.id)
  expect(screen?.skipped).toEqual([
    { path: "skills/Review/SKILL.md", pack: "Design" },
  ])
})

test("the oldest version left has nothing to compare with", async () => {
  const { account, tool } = await newTool()
  await tool.push({ [SKILL]: "one", "skills/review/a.md": "a" }, 0)
  await tool.push({ [SKILL]: "two" }, 1)
  const { bagId } = tool
  const first = await bagView.version(account.id, bagId, 1)
  expect(first).toMatchObject({ parentKept: true, fileCount: 2 })

  await client`delete from bag_version where bag_id = ${bagId} and seq = 1`
  const { versions } = await bagView.history(account.id, bagId)
  expect(versions).toMatchObject([{ seq: 2, fileCount: null }])
  expect(await bagView.version(account.id, bagId, 2)).toMatchObject({
    parentKept: false,
    fileCount: null,
    files: [],
    packs: [],
  })
  expect(
    await bagView.fileChange(account.id, bagId, 2, SKILL, "parent")
  ).toEqual({ status: "gone" })
})

test("an old version is compared with the pack's release of its time", async () => {
  const { account, tool } = await newTool()
  await tool.push({ "instructions/shared.md": "Mine" }, 0)
  const slug = await givePack(account.id, tool.bagId, { [SKILL]: "Notes 1\n" })
  await tool.push({ [SKILL]: "Notes 1\nmine\n" }, 2)
  const change = () =>
    bagView.fileChange(account.id, tool.bagId, 3, SKILL, "parent")
  const before = await change()
  expect(before).toMatchObject({
    patch: expect.stringContaining("@@ -1,1 +1,2 @@\n Notes 1\n+mine"),
  })
  await release(slug, "2.0.0", { [SKILL]: "Notes 2, rewritten\n" })
  expect(await change()).toEqual(before)
  // The next version is made on the new release.
  await tool.push({ [SKILL]: "Notes 2, rewritten\nmine\n" }, 3)
  await tool.push({ "skills/review/b.md": "b" }, 4)
  const version = await bagView.version(account.id, tool.bagId, 3)
  expect(version?.files).toMatchObject([{ path: SKILL, status: "changed" }])
})

test("a big bag gives an answer of bounded size that says what it leaves out", async () => {
  const { account, tool } = await newTool()
  const hook = (command: string) =>
    JSON.stringify({ name: "long", event: "stop", command })
  await tool.push(
    {
      "skills/s/SKILL.md": skill("d".repeat(12_000)),
      "hooks/long.json": hook("x".repeat(2_000)),
    },
    0
  )
  await client`
    update bag_version set manifest = manifest
      || (select jsonb_object_agg('skills/s' || n || '/SKILL.md', manifest -> 'skills/s/SKILL.md')
          from generate_series(1, 1990) as n)
      || (select jsonb_object_agg('skills/s/refs/' || n || '.md', manifest -> 'skills/s/SKILL.md')
          from generate_series(1, 400) as n)
    where bag_id = ${tool.bagId}`
  const screen = await bagView.screen(account.id)
  expect(Buffer.byteLength(JSON.stringify(screen))).toBeLessThan(1024 * 1024)
  const [skills, hooks] = screen?.groups ?? []
  expect(skills?.total).toBe(1_991)
  expect(skills?.items.length).toBeGreaterThan(500)
  expect(skills?.items[0]).toMatchObject({
    description: `${"d".repeat(499)}…`,
    fileCount: 401,
  })
  expect(skills?.items[0]?.files[0]?.name).toBe("SKILL.md")
  expect(skills?.items[0]?.files).toHaveLength(100)
  // The small group is whole, however big the other one is.
  expect(hooks).toMatchObject({
    total: 1,
    items: [{ code: `${"x".repeat(499)}…` }],
  })
})

test("another account sees nothing of a bag", async () => {
  const [ada, bob] = [await newTool(), await newTool()]
  await ada.tool.push({ [SKILL]: "secret plan" }, 0)
  const { bagId } = ada.tool
  const { id } = bob.account
  expect((await bagView.screen(id))?.bag.id).toBe(bob.tool.bagId)
  const refused = { code: "not_found" }
  await expect(bagView.file(id, bagId, SKILL)).rejects.toMatchObject(refused)
  await expect(bagView.history(id, bagId)).rejects.toMatchObject(refused)
  await expect(bagView.version(id, bagId, 1)).rejects.toMatchObject(refused)
  await expect(
    bagView.fileChange(id, bagId, 1, SKILL, "parent")
  ).rejects.toMatchObject(refused)
  expect(await bagView.undoTarget(id, bagId)).toEqual({
    headSeq: 0,
    target: { status: "first" },
  })
})

test("two long texts with nothing in common still give a whole patch", () => {
  const text = (word: string) =>
    Array.from({ length: 5_000 }, (_, line) => `${word} ${line}`).join("\n")
  const patch = bagView.patchOf("a.md", text("old"), text("new"))
  expect(patch).toContain("@@ -1,5000 +1,5000 @@")
  expect(patch.split("\n")).toHaveLength(10_003)
  expect(bagView.patchOf("a.md", "one\r\n", "one\n")).toBe("")
  expect(bagView.patchOf("a.md", "", "one\n")).toBe(
    "--- a.md\n+++ a.md\n@@ -0,0 +1,1 @@\n+one"
  )
})

test.each([
  ["description: On one line", "On one line"],
  ["description: Plain text # a remark", "Plain text"],
  ['description: "Quoted: \\"yes\\""\nname: x', 'Quoted: "yes"'],
  ["description: 'It''s quoted'", "It's quoted"],
  [
    "description: >-\n  Folded on\n  two lines # kept\nname: x",
    "Folded on two lines # kept",
  ],
  ["description: Starts here\n  and goes on", "Starts here and goes on"],
  ["name: x", null],
])("reads the description from %j", (matter, expected) => {
  expect(skillDescription(`---\n${matter}\n---\n# Title\n`)).toBe(expected)
})

test("text without front matter has no description", () => {
  expect(skillDescription("# description: no\n")).toBeNull()
})
