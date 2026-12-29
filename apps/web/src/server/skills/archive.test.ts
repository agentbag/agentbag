import { gzipSync } from "node:zlib"
import { packTar } from "modern-tar"
import { expect, test } from "vitest"
import { ArchiveError, readArchive } from "./archive"
import { archiveOf, COMMIT, streamOf, type TestEntry } from "./testing"

const LIMITS = {
  maxArchiveBytes: 100_000,
  maxUnpackedBytes: 1_000_000,
  maxEntries: 50,
  maxFileBytes: 1_000,
  maxKeptBytes: 5_000,
  maxKeptFiles: 10,
}

const read = async (
  entries: TestEntry[],
  limits: Partial<typeof LIMITS> = {},
  wants: (path: string) => boolean = () => true
) => readArchive(await archiveOf(entries), { ...LIMITS, ...limits }, wants)

const reasonOf = async (reading: Promise<unknown>) => {
  try {
    await reading
  } catch (error) {
    if (error instanceof ArchiveError) return error.reason
    throw error
  }
  return null
}

test("an archive gives the wanted files, without its own top folder", async () => {
  const { commit, entries } = await read(
    [
      { name: "skills/tidy/SKILL.md", text: "Tidy." },
      { name: "src/index.ts", text: "no" },
    ],
    {},
    (path) => path.startsWith("skills/")
  )
  expect(commit).toBe(COMMIT)
  expect(entries).toEqual([
    {
      path: "skills/tidy/SKILL.md",
      kind: "file",
      bytes: new TextEncoder().encode("Tidy."),
    },
  ])
})

test("files that are left out do not hold up those that are wanted", async () => {
  const some = Array.from({ length: 40 }, (_, n) => ({
    name: `${n % 3 ? "src" : "skills"}/${n}.txt`,
    text: `${n}`.repeat(300),
  }))
  const { entries } = await read(
    some,
    { maxKeptBytes: 100_000, maxKeptFiles: 40 },
    (path) => path.startsWith("skills/")
  )
  expect(entries).toHaveLength(14)
  for (const entry of entries) {
    const [, n = ""] = /(\d+)/.exec(entry.path) ?? []
    expect(entry).toMatchObject({
      bytes: new TextEncoder().encode(n.repeat(300)),
    })
  }
})

test.each([
  ["a step up", "top/skills/../../../etc/passwd"],
  ["a step up at the end", "top/skills/.."],
  ["an absolute path", "/etc/passwd"],
  ["a second top folder", "other/SKILL.md"],
  ["no folder at all", "SKILL.md"],
])("an archive with %s is refused whole", async (_, raw) => {
  const reading = read([
    { name: "skills/tidy/SKILL.md", text: "Tidy." },
    { raw, text: "x" },
  ])
  expect(await reasonOf(reading)).toBe("broken")
})

test("a link is named and never followed", async () => {
  const { entries } = await read([
    { name: "skills/tidy/a", link: "/etc/passwd", type: "symlink" },
    { name: "skills/tidy/b", link: "top/x", type: "link" },
  ])
  expect(entries).toEqual([
    { path: "skills/tidy/a", kind: "link" },
    { path: "skills/tidy/b", kind: "link" },
  ])
})

test("a file over the limit is named and not read", async () => {
  const { entries } = await read([
    { name: "skills/tidy/big.txt", text: "x".repeat(1_001) },
  ])
  expect(entries).toEqual([{ path: "skills/tidy/big.txt", kind: "too-large" }])
})

test("an archive that holds too much is stopped", async () => {
  const some = Array.from({ length: 12 }, (_, n) => ({
    name: `skills/tidy/${n}.txt`,
    text: "x".repeat(900),
  }))
  expect(await reasonOf(read(some, { maxEntries: 5 }))).toBe("too_large")
  expect(await reasonOf(read(some, { maxArchiveBytes: 50 }))).toBe("too_large")
})

test("what is over the limit to keep is named without its bytes", async () => {
  const some = Array.from({ length: 4 }, (_, n) => ({
    name: `${n}.txt`,
    text: "x".repeat(900),
  }))
  const kinds = async (limits: Partial<typeof LIMITS>) =>
    (await read(some, limits)).entries.map(({ kind }) => kind)
  const two = ["file", "file", "too-large", "too-large"]
  expect(await kinds({ maxKeptBytes: 2_000 })).toEqual(two)
  expect(await kinds({ maxKeptFiles: 2 })).toEqual(two)
})

test("an archive that unpacks without end is stopped", async () => {
  // 20 MB of nothing are 20 KB when packed.
  const bomb = [{ name: "zeros", text: "\0".repeat(20_000_000) }]
  const reading = read(bomb, {}, () => false)
  expect(await reasonOf(reading)).toBe("too_large")
})

test("what is no whole archive is refused", async () => {
  const wants = () => true
  const text = streamOf(new TextEncoder().encode("Not found"))
  expect(await reasonOf(readArchive(text, LIMITS, wants))).toBe("broken")
  const tar = await packTar([
    { header: { name: "top/a", size: 3, type: "file" }, body: "abc" },
  ])
  const cut = streamOf(gzipSync(tar.subarray(0, 514)))
  expect(await reasonOf(readArchive(cut, LIMITS, wants))).toBe("broken")
})
