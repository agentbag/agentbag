import { describe, expect, test } from "vitest"
import {
  applyChanges,
  Change,
  diffManifests,
  type FileEntry,
  isTombstone,
  isUnknownEntry,
  localChanges,
  type Manifest,
  manifestTag,
  mergeChanges,
  type PackRef,
  ReceivedManifest,
  resolveFiles,
} from "../src/index.ts"

const sha = (digit: string) => digit.repeat(64)
const file = (digit: string) => ({ sha256: sha(digit), size: 1 })
const script = (digit: string) => ({ ...file(digit), exec: true as const })
const gone = { deleted: true as const }
const none: ReadonlySet<string> = new Set()
const P = "skills/a/SKILL.md"

const put = (path: string, digit: string): Change => ({
  path,
  op: "put",
  ...file(digit),
})
const del = (path: string): Change => ({ path, op: "delete" })
const reset = (path: string): Change => ({ path, op: "reset" })

describe("manifestTag", () => {
  const m: Manifest = { "a/1": file("1"), "b/2": script("2"), "c/3": gone }
  const packs: PackRef[] = [
    { slug: "design", pin: null },
    { slug: "git", pin: "1.0.0" },
  ]

  test("does not depend on key order", async () => {
    const reordered = { "c/3": gone, "b/2": script("2"), "a/1": file("1") }
    expect(await manifestTag(reordered)).toBe(await manifestTag(m))
    expect(await manifestTag(m, [])).toBe(await manifestTag(m))
  })

  test("never changes for the same content", async () => {
    // sha256 of [[["a/1","11…",1,false],["b/2","22…",1,true],["c/3",null]],
    // [["design",null],["git","1.0.0"]]], worked out outside this package.
    expect(await manifestTag(m, packs)).toBe(
      "78a949f0dd6d58e39454cc9ff13e6efc87dfbb885b2c1f12273a26a87e047fa4"
    )
  })

  test("changes with every part of an entry and with the pack list", async () => {
    const variants = [
      await manifestTag(m),
      await manifestTag({ ...m, "a/1": file("3") }),
      await manifestTag({ ...m, "a/1": script("1") }),
      await manifestTag({ ...m, "a/1": gone }),
      await manifestTag({ ...m, "d/4": file("1") }),
      await manifestTag(m, packs),
      await manifestTag(m, [...packs].reverse()),
      await manifestTag(m, [{ slug: "design", pin: "1.0.0" }]),
    ]
    expect(new Set(variants).size).toBe(variants.length)
    for (const tag of variants) expect(tag).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe("diffManifests and applyChanges", () => {
  test("round-trip every kind of difference", () => {
    const from: Manifest = {
      same: file("1"),
      edited: file("1"),
      "exec-only": file("1"),
      removed: file("1"),
      "removed-over-pack": file("1"),
      hidden: file("1"),
      unhidden: gone,
      "hidden-to-file": gone,
    }
    const to: Manifest = {
      same: file("1"),
      edited: file("2"),
      "exec-only": script("1"),
      hidden: gone,
      "hidden-to-file": file("3"),
      added: script("4"),
    }
    const packPaths = new Set(["hidden", "removed-over-pack", "unhidden"])
    const changes = diffManifests(from, to)
    expect(applyChanges(from, changes, packPaths)).toEqual(to)
    for (const change of changes)
      expect(Change.safeParse(change).success).toBe(true)
    expect(changes.map((c) => c.path)).not.toContain("same")
    expect(diffManifests(to, to)).toEqual([])
    expect(from.edited).toEqual(file("1"))
  })

  test("a file that became a tombstone is a delete", () => {
    expect(diffManifests({ [P]: file("1") }, { [P]: gone })).toEqual([del(P)])
    expect(diffManifests({ [P]: file("1") }, {})).toEqual([reset(P)])
  })

  test("delete hides what a pack supplies and removes anything else", () => {
    const m = { [P]: file("1") }
    expect(applyChanges(m, [del(P)], none)).toEqual({})
    expect(applyChanges(m, [del(P)], new Set([P]))).toEqual({ [P]: gone })
    expect(applyChanges({}, [del(P)], new Set([P]))).toEqual({ [P]: gone })
  })

  test("reset removes the own file and the tombstone", () => {
    const pack = new Set([P])
    expect(applyChanges({ [P]: file("1") }, [reset(P)], pack)).toEqual({})
    expect(applyChanges({ [P]: gone }, [reset(P)], pack)).toEqual({})
  })

  test("the paths of a pack may be a Map of its files", () => {
    const packFiles = new Map([[P, file("2")]])
    expect(applyChanges({}, [del(P)], packFiles)).toEqual({ [P]: gone })
  })

  test("names of object methods are ordinary paths", () => {
    const to = Object.fromEntries([["constructor", file("1")]])
    expect(diffManifests({}, to)).toEqual([put("constructor", "1")])
    const own = applyChanges({}, [put("__proto__", "1")], none)
    expect(Object.keys(own)).toEqual(["__proto__"])
  })
})

describe("Change", () => {
  test.each([
    { path: "../x", op: "delete" },
    { path: P, op: "delete", sha256: sha("1") },
    { path: P, op: "put", sha256: "ABC", size: 1 },
    { path: P, op: "put", sha256: sha("1"), size: -1 },
    { path: P, op: "put", sha256: sha("1"), size: 1, exec: false },
    { path: P, op: "move" },
  ])("refuses %j", (change) => {
    expect(Change.safeParse(change).success).toBe(false)
  })
})

describe("mergeChanges", () => {
  const merge = (
    base: Manifest,
    head: Manifest,
    changes: Change[],
    options: {
      baseIsEmpty?: boolean
      packFiles?: ReadonlyMap<string, FileEntry>
    } = {}
  ) =>
    mergeChanges({
      base,
      head,
      changes,
      baseIsEmpty: options.baseIsEmpty ?? false,
      packFiles: options.packFiles ?? new Map(),
    })
  const other = "skills/b/SKILL.md"

  test("takes a change only the incoming side made", () => {
    const base = { [P]: file("1") }
    const head = { [P]: file("1"), [other]: file("9") }
    expect(merge(base, head, [put(P, "2")])).toEqual({
      manifest: { [P]: file("2"), [other]: file("9") },
      conflicts: [],
      changed: true,
    })
    expect(merge(base, head, [del(P)])).toEqual({
      manifest: { [other]: file("9") },
      conflicts: [],
      changed: true,
    })
    expect(merge({}, {}, [put(P, "1")]).manifest).toEqual({ [P]: file("1") })
  })

  test("keeps a change only the head made", () => {
    const base = { [P]: file("1") }
    const head = { [P]: file("2"), [other]: file("9") }
    const nothing = { manifest: head, conflicts: [], changed: false }
    expect(merge(base, head, [])).toEqual(nothing)
    expect(merge(base, head, [put(P, "1")])).toEqual(nothing)
  })

  test("has nothing to do when both made the same change", () => {
    const base = { [P]: file("1") }
    const head = { [P]: file("2") }
    expect(merge(base, head, [put(P, "2")])).toEqual({
      manifest: head,
      conflicts: [],
      changed: false,
    })
    expect(merge(base, {}, [del(P)])).toEqual({
      manifest: {},
      conflicts: [],
      changed: false,
    })
  })

  test("lets the last edit win and records what it replaced", () => {
    const expected = {
      manifest: { [P]: file("3") },
      conflicts: [
        { path: P, winner: "incoming", kept: file("3"), replaced: file("2") },
      ],
      changed: true,
    }
    const head = { [P]: file("2") }
    expect(merge({ [P]: file("1") }, head, [put(P, "3")])).toEqual(expected)
    // Both sides created the file since a base that did not have it.
    expect(merge({}, head, [put(P, "3")])).toEqual(expected)
  })

  test("an incoming edit beats a delete in the head", () => {
    const expected = {
      manifest: { [P]: file("3") },
      conflicts: [
        { path: P, winner: "incoming", kept: file("3"), replaced: null },
      ],
      changed: true,
    }
    const base = { [P]: file("1") }
    const packFiles = new Map([[P, file("8")]])
    expect(merge(base, {}, [put(P, "3")])).toEqual(expected)
    expect(merge(base, { [P]: gone }, [put(P, "3")], { packFiles })).toEqual({
      ...expected,
      conflicts: [
        { path: P, winner: "incoming", kept: file("3"), replaced: gone },
      ],
    })
  })

  test("an edit in the head beats an incoming delete", () => {
    const base = { [P]: file("1") }
    const head = { [P]: file("2") }
    const expected = {
      manifest: head,
      conflicts: [{ path: P, winner: "head", kept: file("2"), replaced: null }],
      changed: false,
    }
    const packFiles = new Map([[P, file("8")]])
    expect(merge(base, head, [del(P)])).toEqual(expected)
    expect(merge(base, head, [del(P)], { packFiles })).toEqual({
      ...expected,
      conflicts: [{ path: P, winner: "head", kept: file("2"), replaced: gone }],
    })
    expect(merge(base, head, [reset(P)])).toEqual(expected)
  })

  test("stores a tombstone for a deleted path that a pack supplies", () => {
    const packFiles = new Map([[P, file("8")]])
    const own = { [P]: file("1") }
    const hidden = { [P]: gone }
    expect(merge({}, {}, [del(P)], { packFiles })).toEqual({
      manifest: hidden,
      conflicts: [],
      changed: true,
    })
    expect(merge(own, own, [del(P)], { packFiles }).manifest).toEqual(hidden)
    expect(merge(hidden, hidden, [del(P)], { packFiles }).changed).toBe(false)
    // The pack has left the list since: the marker stays, nothing changed.
    expect(merge(hidden, hidden, [del(P)]).changed).toBe(false)
    expect(merge(hidden, hidden, [reset(P)], { packFiles }).manifest).toEqual(
      {}
    )
  })

  test("treats a new executable bit as a change", () => {
    const m = { [P]: file("1") }
    expect(merge(m, m, [{ path: P, op: "put", ...script("1") }])).toEqual({
      manifest: { [P]: script("1") },
      conflicts: [],
      changed: true,
    })
  })

  test("ignores a different claimed size of the same content", () => {
    const m = { [P]: file("1") }
    const change: Change = { path: P, op: "put", sha256: sha("1"), size: 999 }
    expect(merge(m, m, [change])).toEqual({
      manifest: m,
      conflicts: [],
      changed: false,
    })
  })

  test("a conflict holds whole entries, so a restore keeps the bit", () => {
    const [conflict] = merge({ [P]: script("1") }, { [P]: script("2") }, [
      { path: P, op: "put", ...script("3") },
    ]).conflicts
    expect(conflict).toEqual({
      path: P,
      winner: "incoming",
      kept: script("3"),
      replaced: script("2"),
    })
    const bitOnly = merge({ [P]: file("1") }, { [P]: script("2") }, [
      put(P, "2"),
    ])
    expect(bitOnly.conflicts).toEqual([
      { path: P, winner: "incoming", kept: file("2"), replaced: script("2") },
    ])
  })

  test("drops a file that is the same as the pack's", () => {
    const packFiles = new Map<string, FileEntry>([
      [P, script("1")],
      [other, file("2")],
    ])
    const same: Change[] = [
      { path: P, op: "put", ...script("1") },
      put(other, "2"),
    ]
    const nothing = { manifest: {}, conflicts: [], changed: false }
    for (const baseIsEmpty of [true, false])
      expect(merge({}, {}, same, { packFiles, baseIsEmpty })).toEqual(nothing)
    // A machine without executable bits sends the same content without it.
    expect(
      merge({}, {}, [put(P, "1")], { packFiles, baseIsEmpty: true })
    ).toEqual(nothing)
    // With an own entry in the head the usual rules hold.
    expect(
      merge({ [other]: gone }, { [other]: gone }, same, { packFiles }).manifest
    ).toEqual({ [other]: file("2") })
    expect(
      merge({}, { [other]: file("3") }, [put(other, "2")], {
        packFiles,
        baseIsEmpty: true,
      }).conflicts
    ).toEqual([
      { path: other, winner: "head", kept: file("3"), replaced: file("2") },
    ])
  })

  describe("from nothing", () => {
    const baseIsEmpty = true

    test("adds what the head lacks", () => {
      const head = { [other]: file("9") }
      expect(merge({}, head, [put(P, "1")], { baseIsEmpty })).toEqual({
        manifest: { [P]: file("1"), [other]: file("9") },
        conflicts: [],
        changed: true,
      })
    })

    test("the head wins and the incoming content is kept as replaced", () => {
      const head = { [P]: file("2") }
      expect(merge({}, head, [put(P, "3")], { baseIsEmpty })).toEqual({
        manifest: head,
        conflicts: [
          { path: P, winner: "head", kept: file("2"), replaced: file("3") },
        ],
        // A version has to exist for the replaced content to be restorable.
        changed: true,
      })
    })

    test("the head wins with its tombstone and with a pack's file too", () => {
      const options = { baseIsEmpty, packFiles: new Map([[P, file("8")]]) }
      const heads: Manifest[] = [{ [P]: gone }, {}]
      for (const head of heads)
        expect(merge({}, head, [put(P, "3")], options)).toEqual({
          manifest: head,
          conflicts: [
            {
              path: P,
              winner: "head",
              kept: head[P] ?? null,
              replaced: file("3"),
            },
          ],
          changed: true,
        })
    })

    test("the same content changes nothing, with or without the bit", () => {
      for (const head of [{ [P]: file("1") }, { [P]: script("1") }])
        expect(merge({}, head, [put(P, "1")], { baseIsEmpty })).toEqual({
          manifest: head,
          conflicts: [],
          changed: false,
        })
    })
  })

  test("does not change its input", () => {
    const head = Object.freeze({ [P]: file("1") })
    merge(head, head, [put(P, "2"), put(other, "3")])
    expect(head).toEqual({ [P]: file("1") })
  })
})

describe("resolveFiles", () => {
  test("later layers win and the bag's own files come last", () => {
    expect(
      resolveFiles(
        [
          { a: file("1"), b: file("1"), c: file("1") },
          { b: script("2"), c: file("2") },
        ],
        { c: file("3"), d: file("4") }
      )
    ).toEqual({
      a: { ...file("1"), source: 0 },
      b: { ...script("2"), source: 1 },
      c: { ...file("3"), source: "own" },
      d: { ...file("4"), source: "own" },
    })
  })

  test("a tombstone drops the path", () => {
    expect(
      resolveFiles([{ a: file("1"), b: file("1") }, { b: gone }], { a: gone })
    ).toEqual({})
  })
})

describe("localChanges", () => {
  test("reports edits, new files and files that the user removed", () => {
    const ledger: Manifest = {
      same: file("1"),
      edited: file("1"),
      bit: file("1"),
      removed: file("1"),
      hidden: gone,
      "hidden-and-back": gone,
    }
    const disk: Manifest = {
      same: file("1"),
      edited: file("2"),
      bit: script("1"),
      added: file("3"),
      "hidden-and-back": file("4"),
    }
    expect(localChanges(ledger, disk)).toEqual([
      put("added", "3"),
      { path: "bit", op: "put", ...script("1") },
      put("edited", "2"),
      put("hidden-and-back", "4"),
      del("removed"),
    ])
    expect(localChanges(ledger, ledger)).toEqual([])
    expect(localChanges({ [P]: file("1") }, { [P]: gone })).toEqual([del(P)])
  })

  test("a pack's file that the user deleted ends as a tombstone", () => {
    const packFiles = new Map([[P, file("1")]])
    const changes = localChanges({ [P]: file("1") }, {})
    expect(applyChanges({}, changes, packFiles)).toEqual({ [P]: gone })
    expect(
      mergeChanges({
        base: {},
        head: {},
        changes,
        baseIsEmpty: false,
        packFiles,
      }).manifest
    ).toEqual({ [P]: gone })
    // An undo needs the other answer: the path has no own entry any more.
    expect(diffManifests({ [P]: file("1") }, {})).toEqual([reset(P)])
  })
})

describe("ReceivedManifest", () => {
  test("reads an entry of a later kind as unknown", () => {
    const parsed = ReceivedManifest.parse({
      file: { ...file("1"), exec: false, later: 1 },
      gone: { deleted: true, later: 1 },
      link: { link: "skills/a" },
      "bad-file": { sha256: "md5", size: 1 },
      "not-gone": { deleted: false },
      nothing: null,
    })
    const kinds = Object.entries(parsed).map(([path, entry]) => [
      path,
      isUnknownEntry(entry) ? "unknown" : isTombstone(entry) ? "gone" : "file",
    ])
    expect(Object.fromEntries(kinds)).toEqual({
      file: "file",
      gone: "gone",
      link: "unknown",
      "bad-file": "unknown",
      "not-gone": "unknown",
      nothing: "unknown",
    })
    expect(parsed.file).toStrictEqual(file("1"))
    expect(ReceivedManifest.parse(parsed)).toEqual(parsed)
  })
})
