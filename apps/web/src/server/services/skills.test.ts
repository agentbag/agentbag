import { randomUUID } from "node:crypto"
import { eq, inArray } from "drizzle-orm"
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest"
import { client, db } from "../db"
import { catalogBlob, catalogSkill, membership } from "../db/schema"
import { newSlug, release, skill } from "../packs/testing"
import { collect } from "../skills/collect"
import { publish } from "../skills/publish"
import {
  archiveOf,
  COMMIT,
  holdCatalogue,
  MIT,
  OTHER_COMMIT,
  type TestEntry,
} from "../skills/testing"
import { countTo, endPro, goPro, newAccount, newTool, sha256 } from "../testing"
import * as bagEdits from "./bagEdits"
import * as bags from "./bags"
import * as bagView from "./bagView"
import * as blobs from "./blobs"
import * as packView from "./packView"
import * as skills from "./skills"
import * as versions from "./versions"

const fetched = vi.spyOn(globalThis, "fetch")
afterEach(() => void fetched.mockReset())
// Published as a whole, in a database that all test files share.
let giveBack: () => Promise<void>
beforeAll(async () => {
  giveBack = await holdCatalogue(client)
}, 120_000)
afterAll(async () => {
  await giveBack()
  await client.end()
})

const answer = async (entries: TestEntry[], commit = COMMIT) =>
  fetched.mockImplementation(
    async () => new Response(await archiveOf(entries, commit))
  )

const SOURCE = {
  repository: `ada/${randomUUID()}`,
  author: "Ada",
  commit: COMMIT,
  licence: "MIT" as const,
  folder: "skills",
  skills: { reviews: ["tidy"], testing: ["ship"] },
}

/** The catalogue at a commit, whose skills say `text`. */
async function pin(commit: string, text: string) {
  await answer(
    [
      { name: "LICENSE", text: MIT },
      { name: "skills/tidy/SKILL.md", text: skill("tidy", text) },
      { name: "skills/tidy/scripts/go.sh", text: "#!/bin/sh\necho go\n" },
      ...(commit === COMMIT
        ? [{ name: "skills/tidy/old.md", text: "Old." }]
        : []),
      { name: "skills/ship/SKILL.md", text: skill("ship", "Ship.") },
    ],
    commit
  )
  await publish((await collect({ ...SOURCE, commit })).skills, db)
  fetched.mockReset()
}
beforeAll(() => pin(COMMIT, "First."))

async function idOf(name: string) {
  const [row] = await db
    .select({ id: catalogSkill.id })
    .from(catalogSkill)
    .where(eq(catalogSkill.name, name))
  return row?.id ?? ""
}

/** An account with an empty bag, and what it does on the website. */
async function person() {
  const account = await newAccount()
  const bagId = await bags.ensurePersonalBag(account.id)
  const author = { accountId: account.id, machineId: null }
  return {
    ...account,
    bagId,
    author,
    head: () => bags.headOf(account.id, bagId),
    add: async (name: string, commit = COMMIT, seq = 0) =>
      skills.addFromCatalogue(
        author,
        bagId,
        { id: await idOf(name), commit },
        seq
      ),
    /** Edits files of the bag by hand. */
    write: async (files: Record<string, string | null>, seq: number) => {
      const changes = []
      for (const [path, text] of Object.entries(files)) {
        if (text === null) {
          changes.push({ path, op: "delete" as const })
          continue
        }
        const hash = sha256(text)
        const bytes = new TextEncoder().encode(text)
        await blobs.store(author, bagId, hash, bytes)
        changes.push({
          path,
          op: "put" as const,
          sha256: hash,
          size: bytes.length,
        })
      }
      const push = { changeId: randomUUID(), baseSeq: seq, changes }
      return versions.push(author, bagId, push)
    },
    entry: async (name: string) =>
      (await skills.screen(account.id))?.skills.find(
        (each) => each.name === name
      ),
  }
}

/** Takes a skill out of a bag, as the button on the website does. */
const removeSkill = (
  accountId: string,
  bagId: string,
  name: string,
  seenSeq: number
) =>
  bagEdits.removeItem(
    { accountId, bagId, changeId: randomUUID(), seenSeq },
    `skills/${name}`
  )

const reasonOf = async (doing: Promise<unknown>) => {
  try {
    await doing
  } catch (error) {
    if (error instanceof skills.SkillRefusal) return error.reason
    return (error as { code?: string }).code
  }
  return null
}

test("a skill of the catalogue becomes the bag's own, with its origin", async () => {
  const ada = await person()
  expect(await ada.entry("tidy")).toMatchObject({
    state: "new",
    author: "Ada",
    licence: "MIT",
    category: "reviews",
    scripts: 1,
  })
  expect(await ada.entry("ship")).toMatchObject({ category: "testing" })

  expect(await ada.add("tidy")).toMatchObject({ seq: 1, created: true })

  const head = await ada.head()
  expect(Object.keys(head.manifest).sort()).toEqual([
    "skills/tidy/LICENSE",
    "skills/tidy/SKILL.md",
    "skills/tidy/old.md",
    "skills/tidy/scripts/go.sh",
  ])
  expect(head.origins.tidy).toMatchObject({
    repository: SOURCE.repository,
    path: "skills/tidy",
    commit: COMMIT,
    licence: "MIT",
  })
  expect(
    await bagView.file(ada.id, ada.bagId, "skills/tidy/SKILL.md")
  ).toMatchObject({ status: "text", text: skill("tidy", "First.") })
  const [version] = (await bagView.history(ada.id, ada.bagId)).versions
  expect(version).toMatchObject({
    kind: "web",
    message: `Added the skill tidy from ${SOURCE.repository}`,
    author: { type: "website" },
  })
  expect(await ada.entry("tidy")).toMatchObject({ state: "added" })
  expect((await skills.screen(ada.id))?.skillCount).toBe(1)
})

test("nobody adds to the bag of another account", async () => {
  const [ada, bob] = [await person(), await person()]
  const what = { id: await idOf("tidy"), commit: COMMIT }
  expect(
    await reasonOf(skills.addFromCatalogue(bob.author, ada.bagId, what, 0))
  ).toBe("not_found")
  expect((await ada.head()).seq).toBe(0)
  await ada.add("tidy")
  expect(await reasonOf(removeSkill(bob.id, ada.bagId, "tidy", 1))).toBe(
    "not_found"
  )
  expect(await reasonOf(skills.updateOf(bob.id, ada.bagId, "tidy"))).toBe(
    "not_found"
  )
})

test("a name that the bag has already is refused, also a pack's", async () => {
  const ada = await person()
  const slug = newSlug()
  await release({ slug, files: { "skills/ship/SKILL.md": skill("ship") } })
  await versions.addPack(ada.author, ada.bagId, {
    changeId: randomUUID(),
    slug,
  })
  expect(await ada.entry("ship")).toMatchObject({ state: "taken" })
  expect(await reasonOf(ada.add("ship", COMMIT, 1))).toBe("name_taken")
  await ada.add("tidy", COMMIT, 1)
  expect(await reasonOf(ada.add("tidy", COMMIT, 2))).toBe("name_taken")
})

test("what was not looked at is not added", async () => {
  const ada = await person()
  expect(await reasonOf(ada.add("tidy", OTHER_COMMIT))).toBe("skill_changed")
  await ada.add("ship")
  // The bag has another version than the page shows.
  expect(await reasonOf(ada.add("tidy", COMMIT, 0))).toBe("conflict")
})

test("undo takes the origin back too, and a removed skill has none", async () => {
  const ada = await person()
  await ada.add("ship")
  await ada.add("tidy", COMMIT, 1)
  const back = { changeId: randomUUID(), from: "version" as const }
  await versions.restore(ada.author, ada.bagId, 1, back)
  expect(Object.keys((await ada.head()).origins)).toEqual(["ship"])
  await versions.restore(ada.author, ada.bagId, 2, {
    ...back,
    changeId: randomUUID(),
  })
  expect(Object.keys((await ada.head()).origins).sort()).toEqual([
    "ship",
    "tidy",
  ])

  await removeSkill(ada.id, ada.bagId, "tidy", 4)
  const head = await ada.head()
  expect(Object.keys(head.origins)).toEqual(["ship"])
  expect(Object.keys(head.manifest)).toEqual([
    "skills/ship/LICENSE",
    "skills/ship/SKILL.md",
  ])
})

test("an edit on a machine keeps the origin", async () => {
  const { account, tool } = await newTool()
  const author = { accountId: account.id, machineId: null }
  const what = { id: await idOf("tidy"), commit: COMMIT }
  await skills.addFromCatalogue(author, tool.bagId, what, 0)
  await tool.push({ "skills/tidy/SKILL.md": skill("tidy", "Mine.") }, 1)
  const { origins, seq } = await bags.headOf(account.id, tool.bagId)
  expect(seq).toBe(2)
  expect(origins.tidy).toMatchObject({ commit: COMMIT })
})

test("an edit on the website keeps the origin, and is a version of the website", async () => {
  const ada = await person()
  await ada.add("tidy")
  const edit = {
    accountId: ada.id,
    bagId: ada.bagId,
    changeId: randomUUID(),
    seenSeq: 1,
  }
  const path = "skills/tidy/SKILL.md"
  const text = skill("tidy", "Mine.")
  const base = sha256(skill("tidy", "First."))
  await bagEdits.write(edit, { path, text, base })
  expect((await ada.head()).origins.tidy).toMatchObject({ commit: COMMIT })
  const versionsNow = await versions.list(ada.id, ada.bagId, { limit: 9 })
  expect(versionsNow.map(({ kind }) => kind)).toEqual(["web", "web"])
  // The catalogue still knows the skill as its own copy.
  expect(await ada.entry("tidy")).toMatchObject({ state: "added" })
})

test("one file that comes back brings no origin for a skill of the user's own", async () => {
  const ada = await person()
  await ada.add("tidy")
  await removeSkill(ada.id, ada.bagId, "tidy", 1)
  const own = { "skills/tidy/SKILL.md": skill("tidy", "My own.") }
  await ada.write(own, 2)
  const back = (path: string) =>
    versions.restore(ada.author, ada.bagId, 1, {
      changeId: randomUUID(),
      from: "version",
      path,
    })
  await back("skills/tidy/old.md")
  expect((await ada.head()).origins).toEqual({})

  // The skill as a whole is gone, so its main file comes back as it was.
  await removeSkill(ada.id, ada.bagId, "tidy", 4)
  await back("skills/tidy/SKILL.md")
  expect((await ada.head()).origins.tidy).toMatchObject({ commit: COMMIT })
})

test("a copy from an address is no copy of the catalogue", async () => {
  const ada = await person()
  await answer(
    [{ name: "skills/tidy/SKILL.md", text: skill("tidy", "Newer still.") }],
    OTHER_COMMIT
  )
  const read = await skills.readAddress(
    ada.id,
    `github.com/${SOURCE.repository}/tree/main/skills/tidy`
  )
  if (read.status !== "found") throw new Error(read.status)
  await skills.addFromAddress(ada.author, ada.bagId, read.skill, 0)
  expect(await ada.entry("tidy")).toMatchObject({ state: "taken" })
  expect(await skills.updateOf(ada.id, ada.bagId, "tidy")).toBeNull()
})

test("an update counts when the user's files are those of it already", async () => {
  const ada = await person()
  await ada.add("tidy")
  try {
    await pin(OTHER_COMMIT, "Second.")
    await ada.write(
      {
        "skills/tidy/SKILL.md": skill("tidy", "Second."),
        "skills/tidy/old.md": null,
      },
      1
    )
    expect(await ada.entry("tidy")).toMatchObject({ state: "update" })
    const update = { name: "tidy", commit: OTHER_COMMIT }
    expect(
      await skills.updateFromCatalogue(ada.author, ada.bagId, update, 2)
    ).toMatchObject({ created: true, seq: 3 })
    expect(await ada.entry("tidy")).toMatchObject({ state: "added" })
  } finally {
    await pin(COMMIT, "First.")
  }
})

test("a newer pinned commit is offered with its changes, and never comes by itself", async () => {
  const [ada, bob] = [await person(), await person()]
  await ada.add("tidy")
  await ada.add("ship", COMMIT, 1)
  await bob.add("tidy")
  const before = await ada.head()
  try {
    await pin(OTHER_COMMIT, "Second.")
    expect(await ada.head()).toEqual(before)
    expect(await ada.entry("tidy")).toMatchObject({ state: "update" })
    // The new commit did not touch this one.
    expect(await ada.entry("ship")).toMatchObject({ state: "added" })

    const update = await skills.updateOf(ada.id, ada.bagId, "tidy")
    expect(update).toMatchObject({ commit: OTHER_COMMIT, changedByYou: false })
    expect(update?.files.map(({ path, status }) => [path, status])).toEqual([
      ["SKILL.md", "changed"],
      ["old.md", "removed"],
    ])
    expect(update?.files[0]).toMatchObject({
      change: { status: "text", patch: expect.stringContaining("+Second.") },
    })

    const apply = (commit: string) =>
      skills.updateFromCatalogue(
        ada.author,
        ada.bagId,
        { name: "tidy", commit },
        2
      )
    expect(await reasonOf(apply(COMMIT))).toBe("skill_changed")
    expect(await apply(OTHER_COMMIT)).toMatchObject({ seq: 3, created: true })
    const head = await ada.head()
    expect(Object.keys(head.manifest)).not.toContain("skills/tidy/old.md")
    expect(head.origins.tidy).toMatchObject({ commit: OTHER_COMMIT })
    expect(await ada.entry("tidy")).toMatchObject({ state: "added" })
    expect(await skills.updateOf(ada.id, ada.bagId, "tidy")).toBeNull()
    // Everybody decides for their own bag.
    expect((await bob.head()).seq).toBe(1)
  } finally {
    await pin(COMMIT, "First.")
  }
})

// The skills of our packs

const PACK_SKILL = "skills/craft/SKILL.md"
const PACK_NOTES = "skills/craft/notes.md"

/** A premium pack whose files say `secret`. */
async function premiumPack(secret: string) {
  const slug = newSlug()
  const next = (version: string, text: string) =>
    release({
      slug,
      version,
      tier: "paid",
      files: { [PACK_SKILL]: skill("craft", text), [PACK_NOTES]: text },
    })
  await next("1.0.0", secret)
  return { slug, next }
}

test("Free reads names and descriptions of a premium pack, and no file", async () => {
  const secret = `Method ${randomUUID()}`
  const { slug } = await premiumPack(secret)
  const { account, tool } = await newTool()
  const { bagId } = tool

  const shown = await skills.screen(account.id)
  const pack = shown?.packs.find((each) => each.slug === slug)
  expect(pack).toMatchObject({
    tier: "paid",
    canRead: false,
    skills: [{ name: "craft", description: expect.any(String) }],
  })
  const sheet = await skills.packSkill(account.id, {
    bagId,
    slug,
    name: "craft",
  })
  expect(sheet).toEqual({ status: "locked" })
  const file = await skills.packSkillFile(account.id, {
    bagId,
    slug,
    name: "craft",
    file: "notes.md",
  })
  expect(file).toEqual({ status: "gone" })
  const packSheet = await packView.detail(account.id, { bagId, slug })
  expect(packSheet?.groups[0]?.items).toHaveLength(1)
  for (const answer of [shown, sheet, file, packSheet]) {
    const text = JSON.stringify(answer)
    expect(text).not.toContain(secret)
    // A hash would name the content to other requests.
    expect(text).not.toContain(sha256(secret))
  }

  // By hash: the machine's own way to contents, through the real routes.
  const hash = sha256(secret)
  expect(await tool.fetch([hash])).toEqual({ blobs: [], rest: [] })
  const claimed = await tool.send(tool.changes({ [PACK_NOTES]: secret }), 0)
  expect(claimed.status).toBe(409)
  expect(await claimed.json()).toMatchObject({
    error: { code: "missing_blobs" },
  })
})

test("Pro reads a premium pack, and keeps its release after Pro ended", async () => {
  const { slug, next } = await premiumPack("First method.")
  const ada = await person()
  await goPro(ada.id)
  const notes = async () =>
    skills.packSkillFile(ada.id, {
      bagId: ada.bagId,
      slug,
      name: "craft",
      file: "notes.md",
    })
  const sheet = () =>
    skills.packSkill(ada.id, { bagId: ada.bagId, slug, name: "craft" })
  expect(await sheet()).toMatchObject({
    status: "open",
    files: [{ name: "SKILL.md" }, { name: "notes.md" }],
  })
  expect(await notes()).toMatchObject({ text: "First method." })

  await versions.addPack(ada.author, ada.bagId, {
    changeId: randomUUID(),
    slug,
  })
  await endPro(ada.id)
  await db
    .update(membership)
    .set({ proEndedAt: new Date() })
    .where(eq(membership.accountId, ada.id))
  await next("2.0.0", "Second method.")
  expect(await notes()).toMatchObject({ text: "First method." })
  const pack = (await skills.screen(ada.id))?.packs.find((p) => p.slug === slug)
  expect(pack).toMatchObject({ canRead: true, inBag: true })

  // Without the pack in the bag there is nothing left to read.
  await versions.removePack(ada.author, ada.bagId, slug, {
    changeId: randomUUID(),
  })
  expect(await notes()).toEqual({ status: "gone" })
  expect(await sheet()).toEqual({ status: "locked" })
})

test("the pack in somebody else's bag opens nothing", async () => {
  const { slug } = await premiumPack("Method.")
  const [ada, bob] = [await person(), await person()]
  await goPro(ada.id)
  await versions.addPack(ada.author, ada.bagId, {
    changeId: randomUUID(),
    slug,
  })
  const what = { bagId: ada.bagId, slug, name: "craft" }
  expect(await reasonOf(skills.packSkill(bob.id, what))).toBe("not_found")
  expect(
    await reasonOf(skills.packSkillFile(bob.id, { ...what, file: "notes.md" }))
  ).toBe("not_found")
})

// From an address

const ADDRESS = "https://github.com/bob/kit/tree/main/skills/tidy"
const REPOSITORY = [
  { name: "LICENSE", text: MIT },
  { name: "skills/tidy/SKILL.md", text: skill("tidy", "Bob's.") },
  { name: "skills/ship/SKILL.md", text: skill("ship") },
  { name: "src/index.ts", text: "no" },
]

test("a skill at an address is shown, then added as it was shown", async () => {
  const ada = await person()
  await answer(REPOSITORY)
  const read = await skills.readAddress(ada.id, ADDRESS)
  if (read.status !== "found") throw new Error(read.status)
  expect(read.skill).toMatchObject({
    name: "tidy",
    repository: "bob/kit",
    path: "skills/tidy",
    commit: COMMIT,
    licence: "MIT",
    scripts: [],
  })
  expect(read.skill.files.map(({ name }) => name)).toEqual([
    "LICENSE",
    "SKILL.md",
  ])
  expect((await ada.head()).seq).toBe(0)

  const { repository, path, commit, tag } = read.skill
  const shown = { repository, path, commit, tag }
  await answer(REPOSITORY)
  await skills.addFromAddress(ada.author, ada.bagId, shown, 0)
  expect(fetched.mock.calls.at(-1)?.[0]).toBe(
    `https://codeload.github.com/bob/kit/tar.gz/${COMMIT}`
  )
  expect((await ada.head()).origins.tidy).toMatchObject({
    repository: "bob/kit",
    commit: COMMIT,
  })
  expect(await ada.entry("tidy")).toMatchObject({ state: "taken" })

  const bob = await person()
  await answer([
    { name: "skills/tidy/SKILL.md", text: skill("tidy", "Another.") },
  ])
  expect(
    await reasonOf(skills.addFromAddress(bob.author, bob.bagId, shown, 0))
  ).toBe("skill_changed")
  expect((await bob.head()).seq).toBe(0)
})

test("a skill without a licence says so", async () => {
  const ada = await person()
  await answer([{ name: "SKILL.md", text: skill("tidy") }])
  const read = await skills.readAddress(ada.id, "github.com/bob/kit")
  expect(read).toMatchObject({
    status: "found",
    skill: { licence: null, path: "", files: [{ name: "SKILL.md" }] },
  })
})

test("a repository with several skills names their folders", async () => {
  const ada = await person()
  await answer(REPOSITORY)
  expect(await skills.readAddress(ada.id, "github.com/bob/kit")).toEqual({
    status: "choose",
    addresses: ["skills/ship", "skills/tidy"].map((path) => ({
      path,
      address: `https://github.com/bob/kit/tree/HEAD/${path}`,
    })),
  })
})

test("a large repository still names its skills", async () => {
  const ada = await person()
  const many = Array.from({ length: 600 }, (_, n) => ({
    name: `docs/${n}.md`,
    text: "x",
  }))
  await answer([...many, ...REPOSITORY])
  expect(await skills.readAddress(ada.id, "github.com/bob/kit")).toMatchObject({
    status: "choose",
    addresses: [{ path: "skills/ship" }, { path: "skills/tidy" }],
  })
  await answer([...many, { name: "SKILL.md", text: skill("tidy") }])
  const read = await skills.readAddress(ada.id, "github.com/bob/kit")
  if (read.status !== "problems") throw new Error(read.status)
  expect(read.problems.length).toBeLessThanOrEqual(20)
})

test("an address with a commit in it says so", async () => {
  const ada = await person()
  const read = async (ref: string) => {
    await answer(REPOSITORY)
    const address = `github.com/bob/kit/tree/${ref}/skills/tidy`
    return skills.readAddress(ada.id, address)
  }
  expect(await read("main")).toMatchObject({ skill: { byCommit: false } })
  expect(await read(COMMIT)).toMatchObject({ skill: { byCommit: true } })
  expect(await read(COMMIT.slice(0, 7))).toMatchObject({
    skill: { byCommit: true },
  })
})

test("only a few repositories are read at once, and one for each account", async () => {
  const people = await Promise.all([1, 2, 3, 4].map(() => person()))
  const waiting: (() => void)[] = []
  fetched.mockImplementation(async () => {
    await new Promise<void>((resolve) => waiting.push(resolve))
    return new Response(await archiveOf(REPOSITORY, COMMIT))
  })
  const [ada, bob, cleo, dan] = people
  const read = (who = ada) => skills.readAddress(who?.id ?? "", ADDRESS)
  const busy = { status: "refused", reason: "busy" }
  const first = read(ada)
  await vi.waitFor(() => expect(waiting).toHaveLength(1))
  expect(await read(ada)).toEqual(busy)
  const others = [read(bob), read(cleo)]
  await vi.waitFor(() => expect(waiting).toHaveLength(3))
  expect(await read(dan)).toEqual(busy)
  for (const go of waiting) go()
  for (const each of await Promise.all([first, ...others])) {
    expect(each).toMatchObject({ status: "found" })
  }
  await answer(REPOSITORY)
  expect(await read(ada)).toMatchObject({ status: "found" })
})

test("what cannot be added says why", async () => {
  const ada = await person()
  const read = (address = ADDRESS) => skills.readAddress(ada.id, address)
  expect(await read("https://127.0.0.1/bob/kit")).toEqual({
    status: "refused",
    reason: "address",
  })
  expect(fetched).not.toHaveBeenCalled()

  fetched.mockResolvedValue(new Response(null, { status: 404 }))
  expect(await read()).toEqual({ status: "refused", reason: "not_found" })
  await answer([{ name: "README.md", text: "Hello." }])
  expect(await read()).toEqual({ status: "refused", reason: "no_skill" })
  await answer([
    ...REPOSITORY,
    { name: "skills/tidy/x", type: "symlink", link: "/etc/passwd" },
  ])
  expect(await read()).toEqual({
    status: "problems",
    problems: ["x: is a link"],
  })
  await answer([...REPOSITORY, { raw: "top/../../x", text: "x" }])
  expect(await read()).toEqual({ status: "refused", reason: "unavailable" })
})

test("an account reads only so many addresses in an hour", async () => {
  const [ada, bob] = [await person(), await person()]
  await answer(REPOSITORY)
  expect(await skills.readAddress(ada.id, ADDRESS)).toMatchObject({
    status: "found",
  })
  await countTo(`skill-addresses:${ada.id}`, 30)
  fetched.mockClear()
  expect(await skills.readAddress(ada.id, ADDRESS)).toEqual({
    status: "refused",
    reason: "rate_limited",
  })
  const shown = {
    repository: "bob/kit",
    path: "skills/tidy",
    commit: COMMIT,
    tag: "x",
  }
  expect(
    await reasonOf(skills.addFromAddress(ada.author, ada.bagId, shown, 0))
  ).toBe("rate_limited")
  expect(fetched).not.toHaveBeenCalled()
  await answer(REPOSITORY)
  expect(await skills.readAddress(bob.id, ADDRESS)).toMatchObject({
    status: "found",
  })
})

// The catalogue itself. Last, because it is published as a whole.

const rowsOf = (repository: string) =>
  db
    .select()
    .from(catalogSkill)
    .where(eq(catalogSkill.repository, repository))
    .orderBy(catalogSkill.path)

test("publishing keeps the ids, and drops what is no longer listed", async () => {
  const from = { ...SOURCE, repository: `ada/${randomUUID()}` }
  const files = (text: string) => [
    { name: "LICENSE", text: MIT },
    { name: "skills/tidy/SKILL.md", text: skill("tidy", text) },
    { name: "skills/ship/SKILL.md", text: skill("ship", text) },
  ]
  const others = await db.select({ id: catalogSkill.id }).from(catalogSkill)
  const old = `Old ${randomUUID()}`
  await answer(files(old))
  await publish((await collect(from)).skills, db)
  const [ship, tidy] = await rowsOf(from.repository)
  expect([ship?.name, tidy?.name]).toEqual(["ship", "tidy"])
  const hash = sha256(skill("tidy", old))
  const stored = () =>
    db
      .select()
      .from(catalogBlob)
      .where(inArray(catalogBlob.sha256, [hash]))
  expect(await stored()).toHaveLength(1)
  // It is the whole catalogue that is published, so the others went.
  expect(await db.$count(catalogSkill)).toBe(2)
  expect(others.every(({ id }) => id !== tidy?.id)).toBe(true)

  await answer(files("New."), OTHER_COMMIT)
  const newer = { ...from, commit: OTHER_COMMIT, skills: { design: ["tidy"] } }
  await publish((await collect(newer)).skills, db)
  expect(await rowsOf(from.repository)).toMatchObject([
    { id: tidy?.id, name: "tidy", commit: OTHER_COMMIT, category: "design" },
  ])
  expect(await stored()).toEqual([])
})
