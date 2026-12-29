import { randomBytes, randomUUID } from "node:crypto"
import {
  ApiError,
  BagHeadResponse,
  type Conflict,
  MissingBlobsResponse,
  PLAN_LIMITS,
  PushVersionResponse,
} from "@agentbag/contract"
import { and, eq, gt, sql } from "drizzle-orm"
import { afterAll, describe, expect, test } from "vitest"
import { client, db } from "../../db"
import {
  apiRateLimit,
  bag,
  bagChange,
  bagVersion,
  blob,
  machine,
  pack,
  packBlob,
  packRelease,
} from "../../db/schema"
import { storedBytes } from "../../services/blobs"
import { hashCredential } from "../../services/credentials"
import * as machines from "../../services/machines"
import * as versions from "../../services/versions"
import {
  addMachine,
  countTo,
  endPro,
  entryOf,
  goPro,
  newAccount,
  newTool,
  sha256,
  Tool,
} from "../../testing"

afterAll(() => client.end())

const SKILL = "skills/review/SKILL.md"
const NOTES = "skills/review/notes.md"
const SHARED = "instructions/shared.md"

async function errorOf(response: Response) {
  return ApiError.parse(await response.json()).error
}

function versionsOf(bagId: string) {
  return db.select().from(bagVersion).where(eq(bagVersion.bagId, bagId))
}

function versionOf(bagId: string, seq: number) {
  return db
    .select()
    .from(bagVersion)
    .where(and(eq(bagVersion.bagId, bagId), eq(bagVersion.seq, seq)))
}

/** Moves versions back in time. */
async function age(bagId: string, seq: number, days: number) {
  await db
    .update(bagVersion)
    .set({ createdAt: new Date(Date.now() - days * 24 * 60 * 60 * 1000) })
    .where(and(eq(bagVersion.bagId, bagId), eq(bagVersion.seq, seq)))
}

/** Publishes a pack release with these files. */
async function publish(
  slug: string,
  version: string,
  files: Record<string, string>
) {
  await db
    .insert(pack)
    .values({ slug, name: slug, summary: slug, tier: "free", agents: [] })
    .onConflictDoNothing()
  const [row] = await db
    .select({ id: pack.id })
    .from(pack)
    .where(eq(pack.slug, slug))
  for (const text of Object.values(files)) {
    await db
      .insert(packBlob)
      .values({ ...entryOf(text), bytes: Buffer.from(text) })
      .onConflictDoNothing()
  }
  const manifest = Object.fromEntries(
    Object.entries(files).map(([path, text]) => [path, entryOf(text)])
  )
  await db
    .insert(packRelease)
    .values({ packId: row?.id ?? "", version, manifest, changelog: "" })
}

/** Puts packs into a version that is there, without making another one. */
async function usePacks(
  { bagId }: Tool,
  seq: number,
  packs: { slug: string; pin: string | null }[]
) {
  await db
    .update(bagVersion)
    .set({ packs })
    .where(and(eq(bagVersion.bagId, bagId), eq(bagVersion.seq, seq)))
}

test("what one machine pushes, another one pulls", async () => {
  const { account, tool: a } = await newTool()
  const b = new Tool(await addMachine(account.id))
  const files = { [SKILL]: "Review with care.", [SHARED]: "" }
  const hashes = Object.values(files).map((text) => sha256(text))

  const empty = await a.resolved()
  expect(empty).toMatchObject({ seq: 0, own: {}, packs: [], files: {} })
  const ask = async () => {
    const answer = await a.call("POST", "/blobs/missing", { sha256: hashes })
    return MissingBlobsResponse.parse(await answer.json()).missing
  }
  expect(await ask()).toEqual(hashes)
  const pushed = await a.push(files, 0)
  expect(pushed).toMatchObject({ seq: 1, created: true, conflicts: [] })
  expect(await ask()).toEqual([])

  const resolved = await b.resolved()
  expect(resolved).toMatchObject({
    seq: 1,
    tag: pushed.tag,
    own: { [SKILL]: entryOf(files[SKILL] ?? "") },
    files: { [SHARED]: { ...entryOf(""), source: "own" } },
  })
  expect(resolved.resolvedTag).not.toBe(empty.resolvedTag)
  expect(await b.pull()).toEqual(files)

  const [version] = await b.versions()
  expect(version).toMatchObject({
    seq: 1,
    kind: "sync",
    machine: { id: a.machineId, name: "laptop" },
  })
})

test("a machine that has the newest files gets 304", async () => {
  const { tool } = await newTool()
  await tool.push({ [SKILL]: "one" }, 0)
  const first = await tool.call("GET", "/head")
  const { resolvedTag } = BagHeadResponse.parse(await first.json())
  expect(first.headers.get("etag")).toBe(`"${resolvedTag}"`)
  const ask = (tag: string) =>
    tool.call("GET", "/head", undefined, { "if-none-match": tag })

  const same = await ask(`"${resolvedTag}"`)
  expect(same.status).toBe(304)
  expect(await same.text()).toBe("")
  expect(same.headers.get("x-bag-seq")).toBe("1")
  // A proxy that compresses an answer marks its tag as weak.
  expect((await ask(`W/"${resolvedTag}"`)).status).toBe(304)

  await tool.push({ [SKILL]: "two" }, 1)
  const changed = await ask(`"${resolvedTag}"`)
  expect(changed.status).toBe(200)
  expect(await changed.json()).toMatchObject({ seq: 2 })
  expect(changed.headers.get("x-bag-seq")).toBe("2")
})

test("a push that arrives twice makes one version", async () => {
  const { tool } = await newTool()
  await tool.push({ [SKILL]: "one" }, 0)
  const changeId = randomUUID()
  const first = await tool.push({ [SKILL]: "two" }, 1, changeId)
  await tool.push({ [SKILL]: "three" }, 2)

  expect(await tool.push({ [SKILL]: "two" }, 1, changeId)).toEqual(first)
  const id = randomUUID()
  const atOnce = await Promise.all([
    tool.push({ [SKILL]: "four" }, 3, id),
    tool.push({ [SKILL]: "four" }, 3, id),
  ])

  expect(atOnce[0]).toEqual(atOnce[1])
  expect(await versionsOf(tool.bagId)).toHaveLength(4)
})

test("a push that changes nothing makes no version, also when repeated", async () => {
  const { tool } = await newTool()
  const first = await tool.push({ [SKILL]: "one" }, 0)
  const changeId = randomUUID()
  // The answer names the head.
  const nothing = { ...first, created: false }

  expect(await tool.push({ [SKILL]: "one" }, 1, changeId)).toEqual(nothing)
  await tool.push({ [SKILL]: "two" }, 1)
  expect(await tool.push({ [SKILL]: "one" }, 1, changeId)).toEqual(nothing)

  expect(await versionsOf(tool.bagId)).toHaveLength(2)
})

test("an edit on an old version is merged into the head", async () => {
  const { tool } = await newTool()
  await tool.push({ [SKILL]: "one", [NOTES]: "one" }, 0)
  await tool.push({ [SKILL]: "two" }, 1)

  const merged = await tool.push({ [NOTES]: "two" }, 1)

  expect(merged).toMatchObject({ seq: 3, conflicts: [] })
  expect(await tool.pull()).toEqual({ [SKILL]: "two", [NOTES]: "two" })
})

test("of two edits the later one wins and the other can be restored", async () => {
  const { tool } = await newTool()
  await tool.push({ [SKILL]: "one", [NOTES]: "stays" }, 0)
  await tool.push({ [SKILL]: "from A" }, 1)

  const { seq, conflicts } = await tool.push({ [SKILL]: "from B" }, 1)

  expect(conflicts).toEqual([
    {
      path: SKILL,
      winner: "incoming",
      kept: entryOf("from B"),
      replaced: entryOf("from A"),
    },
  ])
  expect((await tool.versions())[0]).toMatchObject({ seq, conflicts })
  expect((await tool.pull())[SKILL]).toBe("from B")

  await tool.restore(seq, { path: SKILL, from: "replaced" })
  expect(await tool.pull()).toEqual({ [SKILL]: "from A", [NOTES]: "stays" })
  await tool.restore(1, { path: SKILL })
  expect(await tool.pull()).toEqual({ [SKILL]: "one", [NOTES]: "stays" })
})

test("a machine that never pulled does not replace what is there", async () => {
  const { tool } = await newTool()
  await tool.push({ [SKILL]: "maintained" }, 0)

  const joined = await tool.push({ [SKILL]: "stale", [NOTES]: "new" }, 0)

  expect(joined).toMatchObject({
    seq: 2,
    conflicts: [{ winner: "head", replaced: entryOf("stale") }],
  })
  expect(await tool.pull()).toEqual({ [SKILL]: "maintained", [NOTES]: "new" })

  // A version is made for the conflict alone, or the content would be lost.
  const again = await tool.push({ [SKILL]: "staler" }, 0)
  expect(again).toMatchObject({ seq: 3, created: true })
  await tool.restore(3, { path: SKILL, from: "replaced" })
  expect((await tool.pull())[SKILL]).toBe("staler")
})

test("a push names the blobs that are missing, then goes through", async () => {
  const { tool } = await newTool()
  await tool.upload("here")
  const files = { [SKILL]: "here", [NOTES]: "not here" }
  const changeId = randomUUID()

  const refused = await tool.send(tool.changes(files), 0, changeId)

  expect(refused.status).toBe(409)
  expect(await errorOf(refused)).toMatchObject({
    code: "missing_blobs",
    details: { missing: [sha256("not here")] },
  })
  expect(await versionsOf(tool.bagId)).toEqual([])
  expect(await tool.push(files, 0, changeId)).toMatchObject({ seq: 1 })
})

test("a push on a version that does not exist is refused", async () => {
  const { tool } = await newTool()
  const response = await tool.send([], 7)
  expect(response.status).toBe(400)
  expect((await errorOf(response)).code).toBe("validation")
})

/** What a restore of the database from a backup made at `seq` leaves. */
async function goBackTo({ bagId }: Tool, seq: number) {
  await db.transaction(async (tx) => {
    await tx
      .delete(bagChange)
      .where(
        and(
          eq(bagChange.bagId, bagId),
          gt(sql`(${bagChange.answer}->>'seq')::int`, seq)
        )
      )
    await tx
      .delete(bagVersion)
      .where(and(eq(bagVersion.bagId, bagId), gt(bagVersion.seq, seq)))
    await tx.update(bag).set({ headSeq: seq }).where(eq(bag.id, bagId))
  })
}

describe("a server that went back to a backup", () => {
  /** What both routes say about a machine's version. */
  async function isKnown(tool: Tool, baseSeq: number, baseId?: string) {
    const id = baseId ? `&baseId=${baseId}` : ""
    const answers: (boolean | undefined)[] = []
    for (const path of ["/head", "/resolved"]) {
      const response = await tool.call("GET", `${path}?baseSeq=${baseSeq}${id}`)
      expect(response.status).toBe(200)
      answers.push(BagHeadResponse.parse(await response.json()).isBaseKnown)
    }
    expect(answers[0]).toBe(answers[1])
    return answers[0]
  }

  /** Three versions, of which the last one is gone. */
  async function wentBack() {
    const { tool } = await newTool()
    const pushed = []
    for (const [seq, text] of ["one", "two", "three"].entries())
      pushed.push(await tool.push({ [SKILL]: text }, seq))
    const ids = pushed.map(({ versionId }) => versionId ?? "")
    expect(new Set(ids).size).toBe(3)
    await goBackTo(tool, 2)
    return { tool, ids }
  }

  test("a version is known by its id, also after the number is used again", async () => {
    const { tool, ids } = await wentBack()
    const [first, second, lost] = ids
    expect(await isKnown(tool, 0)).toBe(true)
    expect(await isKnown(tool, 1, first)).toBe(true)
    expect(await isKnown(tool, 2, second)).toBe(true)
    expect(await isKnown(tool, 3, lost)).toBe(false)
    expect(await isKnown(tool, 3)).toBe(false)

    const again = await tool.push({ [SKILL]: "another three" }, 2)
    expect(again.seq).toBe(3)
    expect(await isKnown(tool, 3, lost)).toBe(false)
    expect(await isKnown(tool, 3, again.versionId)).toBe(true)
    expect(await isKnown(tool, 3)).toBe(true)
  })

  test("a version that the cleanup has deleted is known", async () => {
    const { tool, ids } = await wentBack()
    await db
      .delete(bagVersion)
      .where(and(eq(bagVersion.bagId, tool.bagId), eq(bagVersion.seq, 1)))
    expect(await isKnown(tool, 1, ids[0])).toBe(true)
    // It merges like a push from nothing, as before.
    const changes = tool.changes({ [NOTES]: null })
    const body = { changeId: randomUUID(), baseSeq: 1, baseId: ids[0], changes }
    expect((await tool.call("POST", "/versions", body)).status).toBe(200)
  })

  test("a push on a version that is gone is refused by a code of its own", async () => {
    const { tool, ids } = await wentBack()
    const lost = ids[2]
    const send = async (baseSeq: number, baseId?: string) => {
      const changes = tool.changes({ [SKILL]: null })
      const body = { changeId: randomUUID(), baseSeq, baseId, changes }
      const response = await tool.call("POST", "/versions", body)
      if (response.ok) return 200
      return [response.status, (await errorOf(response)).code]
    }
    expect(await send(3, lost)).toEqual([409, "unknown_base"])
    // A tool from before the ids.
    expect(await send(3)).toEqual([400, "validation"])
    await tool.push({ [SKILL]: "another three" }, 2)
    expect(await send(3, lost)).toEqual([409, "unknown_base"])
    expect(await tool.pull()).toEqual({ [SKILL]: "another three" })
    expect(await send(3)).toBe(200)
  })

  test("the newest version's id comes with every answer", async () => {
    const { tool } = await newTool()
    const head = async (headers = {}) =>
      tool.call("GET", "/head", undefined, headers)
    const empty = await head()
    expect(await empty.json()).not.toHaveProperty("versionId")
    expect(empty.headers.get("x-bag-version-id")).toBeNull()

    const pushed = await tool.push({ [SKILL]: "one" }, 0)
    const { versionId } = pushed
    // Also when nothing changed, and in the answer to a repeated change.
    const changeId = randomUUID()
    for (let i = 0; i < 2; i++)
      expect(await tool.push({ [SKILL]: "one" }, 1, changeId)).toMatchObject({
        created: false,
        versionId,
      })
    const answer = BagHeadResponse.parse(await (await head()).json())
    expect(answer).toEqual({
      seq: 1,
      tag: pushed.tag,
      resolvedTag: answer.resolvedTag,
      versionId,
    })
    expect(await tool.resolved()).toMatchObject({ versionId })
    const tag = `"${answer.resolvedTag}"`
    const same = await head({ "if-none-match": tag })
    expect(same.status).toBe(304)
    expect(same.headers.get("x-bag-version-id")).toBe(versionId)
  })

  test("nobody learns about the versions of another account's bag", async () => {
    const { tool, ids } = await wentBack()
    const { tool: bob } = await newTool()
    const query = `?baseSeq=1&baseId=${ids[0]}`
    for (const path of ["/head", "/resolved"]) {
      const answer = await bob.on(tool.bagId).call("GET", path + query)
      expect(answer.status).toBe(404)
    }
    // Its own bag has another version of that number.
    await bob.push({ [SKILL]: "one" }, 0)
    expect(await isKnown(bob, 1, ids[0])).toBe(false)
  })
})

test("paths that cannot share one disk are refused", async () => {
  const { tool } = await newTool()
  await tool.push({ [SKILL]: "one", "hooks/scripts/run/a.sh": "one" }, 0)
  const collide = async (path: string) => {
    const response = await tool.send(tool.changes({ [path]: "one" }), 1)
    expect(response.status).toBe(409)
    const { code, details } = await errorOf(response)
    expect(code).toBe("path_collision")
    return details
  }

  expect(await collide("skills/review/skill.md")).toEqual({
    collisions: [{ kind: "case", paths: [SKILL, "skills/review/skill.md"] }],
  })
  expect(await collide("hooks/scripts/Run/b.sh")).toMatchObject({
    collisions: [{ kind: "case" }],
  })
  expect(await collide("hooks/scripts/run")).toMatchObject({
    collisions: [{ kind: "file-and-folder" }],
  })
  expect(await versionsOf(tool.bagId)).toHaveLength(1)
})

test("packs lie under the bag's own files", async () => {
  const { tool } = await newTool()
  const [one, two] = [`one-${randomUUID()}`, `two-${randomUUID()}`]
  await publish(one, "1.0.0", { [SKILL]: "one 1", [NOTES]: "one 1" })
  await publish(two, "1.0.0", { [NOTES]: "two 1" })
  await publish(two, "2.0.0", { [NOTES]: "two 2" })
  await tool.push({ [SHARED]: "mine" }, 0)
  await usePacks(tool, 1, [
    { slug: one, pin: null },
    { slug: two, pin: "1.0.0" },
  ])

  const before = await tool.resolved()
  expect(before.packs).toEqual([
    { slug: one, version: "1.0.0" },
    { slug: two, version: "1.0.0" },
  ])
  expect(before.files).toMatchObject({
    [SKILL]: { source: one },
    [NOTES]: { source: two },
    [SHARED]: { source: "own" },
  })
  expect(await tool.pull()).toEqual({
    [SKILL]: "one 1",
    [NOTES]: "two 1",
    [SHARED]: "mine",
  })

  // A release reaches the bag that follows the latest, without a version.
  await publish(one, "1.1.0", { [SKILL]: "one 2" })
  const after = await tool.resolved()
  expect(after).toMatchObject({ seq: 1, tag: before.tag })
  expect(after.resolvedTag).not.toBe(before.resolvedTag)

  // Deleting a pack's file hides it, and the pack list stays.
  await tool.push({ [SKILL]: null, [NOTES]: "my own" }, 1)
  expect((await tool.resolved()).own[SKILL]).toEqual({ deleted: true })
  expect(await tool.pull()).toEqual({ [NOTES]: "my own", [SHARED]: "mine" })
})

test("undo walks back one step at a time, with the pack list", async () => {
  const { tool } = await newTool()
  const slug = `pack-${randomUUID()}`
  await publish(slug, "1.0.0", { [NOTES]: "from the pack" })
  await tool.push({ [SKILL]: "one" }, 0)
  await tool.push({ [SKILL]: "two" }, 1)
  await usePacks(tool, 2, [{ slug, pin: null }])
  await tool.push({ [SKILL]: "three" }, 2)
  await db
    .update(bagVersion)
    .set({ packs: [] })
    .where(and(eq(bagVersion.bagId, tool.bagId), eq(bagVersion.seq, 3)))
  /** What the tool does for `undo`. */
  const undo = async () => {
    const [head] = await tool.versions("?limit=1")
    const from = head?.kind === "undo" ? head.restoredSeq : null
    return tool.restore((from ?? head?.seq ?? 0) - 1)
  }

  expect((await undo()).seq).toBe(4)
  expect(await tool.pull()).toEqual({
    [SKILL]: "two",
    [NOTES]: "from the pack",
  })
  expect((await undo()).seq).toBe(5)
  expect(await tool.pull()).toEqual({ [SKILL]: "one" })
  expect((await tool.versions()).map((v) => [v.kind, v.restoredSeq])).toEqual([
    ["undo", 1],
    ["undo", 2],
    ["sync", null],
    ["sync", null],
    ["sync", null],
  ])
})

test("undo after the restore of one file takes back only that", async () => {
  const { tool } = await newTool()
  await tool.push({ [SKILL]: "one", [NOTES]: "one" }, 0)
  await tool.push({ [SKILL]: "two", [NOTES]: "two" }, 1)
  await tool.restore(1, { path: SKILL })

  const [head] = await tool.versions()
  expect(head).toMatchObject({ kind: "undo", restoredSeq: null })
  await tool.restore(2)
  expect(await tool.pull()).toEqual({ [SKILL]: "two", [NOTES]: "two" })
})

test("a restore that arrives twice makes one version", async () => {
  const { tool } = await newTool()
  await tool.push({ [SKILL]: "one" }, 0)
  await tool.push({ [SKILL]: "two" }, 1)
  const changeId = randomUUID()

  const first = await tool.restore(1, { changeId })
  expect(await tool.restore(1, { changeId })).toEqual(first)

  expect(await versionsOf(tool.bagId)).toHaveLength(3)
})

test("a restore of what is not there is refused", async () => {
  const { tool } = await newTool()
  await tool.push({ [SKILL]: "one" }, 0)
  for (const [seq, body] of [
    [9, {}],
    [1, { path: "skills/other/SKILL.md" }],
    [1, { path: SKILL, from: "replaced" }],
  ] as const) {
    const response = await tool.tryRestore(seq, body)
    expect(response.status).toBe(404)
    expect((await errorOf(response)).code).toBe("not_found")
  }
  expect(await versionsOf(tool.bagId)).toHaveLength(1)
})

test("the history is listed in pages, newest first", async () => {
  const { tool } = await newTool()
  for (let seq = 0; seq < 5; seq++) await tool.push({ [SKILL]: `${seq}` }, seq)
  const seqs = async (query: string) =>
    (await tool.versions(query)).map(({ seq }) => seq)
  expect(await seqs("")).toEqual([5, 4, 3, 2, 1])
  expect(await seqs("?limit=2")).toEqual([5, 4])
  expect(await seqs("?limit=2&before=4")).toEqual([3, 2])
})

test("a version outside the history window is hidden but still merges", async () => {
  const { tool } = await newTool()
  await tool.push({ [SKILL]: "one", [NOTES]: "one" }, 0)
  await tool.push({ [SKILL]: "two" }, 1)
  await age(tool.bagId, 1, 32)
  // The first version was replaced this long ago.
  await age(tool.bagId, 2, 31)

  expect((await tool.versions()).map(({ seq }) => seq)).toEqual([2])
  expect((await tool.tryRestore(1)).status).toBe(404)
  expect((await tool.fetch([sha256("one"), sha256("two")])).blobs).toHaveLength(
    2 // "one" is still the content of the notes.
  )

  const merged = await tool.push({ [NOTES]: "two" }, 1)
  expect(merged).toMatchObject({ seq: 3, conflicts: [] })
  expect(await tool.pull()).toEqual({ [SKILL]: "two", [NOTES]: "two" })
  // Only the second version still held "one".
  expect((await tool.fetch([sha256("one")])).blobs).toHaveLength(1)
  await age(tool.bagId, 3, 31)
  expect((await tool.fetch([sha256("one")])).blobs).toEqual([])
})

test("what was replaced after a quiet time can be brought back", async () => {
  const { tool } = await newTool()
  await tool.push({ [SKILL]: "older" }, 0)
  await tool.push({ [SKILL]: "maintained" }, 1)
  await age(tool.bagId, 1, 200)
  await age(tool.bagId, 2, 100)
  await tool.push({ [SKILL]: "a mistake" }, 2)

  expect((await tool.versions()).map(({ seq }) => seq)).toEqual([3, 2])
  expect((await tool.fetch([sha256("maintained")])).blobs).toHaveLength(1)
  expect((await tool.tryRestore(1)).status).toBe(404)
  await tool.restore(2)
  expect(await tool.pull()).toEqual({ [SKILL]: "maintained" })
})

test("blobs come only from this bag, and an answer stays small", async () => {
  const { account, tool } = await newTool()
  await tool.push({ [SKILL]: "old" }, 0)
  await tool.push({ [SKILL]: "new" }, 1)
  await tool.upload("in no version")
  const other = await newTool()
  await other.tool.push({ [SKILL]: "of another account" }, 0)

  const { blobs, rest } = await tool.fetch(
    ["old", "new", "in no version", "of another account"].map(sha256)
  )
  expect(blobs.map(({ data }) => atob(data))).toEqual(["old", "new"])
  expect(rest).toEqual([])

  const large = Array.from({ length: 20 }, () => randomBytes(512 * 1024))
  await db.insert(blob).values(
    large.map((bytes) => ({
      accountId: account.id,
      sha256: sha256(bytes),
      size: bytes.length,
      bytes,
    }))
  )
  const changes = large.map((bytes, i) => ({
    path: `hooks/scripts/${i}.bin`,
    op: "put" as const,
    sha256: sha256(bytes),
    size: bytes.length,
  }))
  expect((await tool.send(changes, 2)).status).toBe(200)

  let wanted = large.map((bytes) => sha256(bytes))
  const got: string[] = []
  while (wanted.length > 0) {
    const answer = await tool.fetch(wanted)
    const length = answer.blobs.reduce((sum, { data }) => sum + data.length, 0)
    expect(length).toBeLessThanOrEqual(8 * 1024 * 1024)
    expect(answer.blobs.length).toBeGreaterThan(0)
    got.push(...answer.blobs.map((each) => each.sha256))
    wanted = answer.rest
  }
  expect(got).toEqual(large.map((bytes) => sha256(bytes)))
})

test("a machine removed while its push waits cannot commit", async () => {
  const { account, tool } = await newTool()
  await tool.upload("one")
  let pushing: Promise<Response> | undefined
  await db.transaction(async (tx) => {
    await tx.select().from(bag).where(eq(bag.id, tool.bagId)).for("update")
    pushing = tool.send(tool.changes({ [SKILL]: "one" }), 0)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(await machines.remove(account.id, tool.machineId)).toBe(true)
  })

  expect((await pushing)?.status).toBe(401)
  expect(await versionsOf(tool.bagId)).toEqual([])
})

test("pushes at once end in one consistent head", async () => {
  const { account, tool: a } = await newTool()
  const b = new Tool(await addMachine(account.id))
  await a.push({ [SKILL]: "one" }, 0)
  const count = 5
  for (let i = 0; i < count; i++) {
    await a.upload(`a${i}`)
    await b.upload(`b${i}`)
  }

  const answers = await Promise.all(
    Array.from({ length: count }, (_, i) => [
      a.send(a.changes({ [`hooks/scripts/a${i}`]: `a${i}` }), 1),
      b.send(b.changes({ [`hooks/scripts/b${i}`]: `b${i}` }), 1),
    ]).flat()
  )

  const seqs: number[] = []
  for (const answer of answers) {
    expect(answer.status).toBe(200)
    seqs.push(PushVersionResponse.parse(await answer.json()).seq)
  }
  expect(seqs.sort((x, y) => x - y)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
  expect(Object.keys(await a.pull())).toHaveLength(2 * count + 1)
  expect((await a.versions()).map(({ seq }) => seq)).toEqual([
    11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1,
  ])
})

test("a push notes that the machine was used", async () => {
  const { tool } = await newTool()
  const long = new Date(0)
  const mine = eq(machine.id, tool.machineId)
  await db.update(machine).set({ activeAt: long }).where(mine)

  await tool.push({ [SKILL]: "one" }, 0)

  const [row] = await db.select().from(machine).where(mine)
  expect(row?.activeAt.getTime()).toBeGreaterThan(Date.now() - 60_000)
})

test("the same file in two accounts is stored for each", async () => {
  const [ada, bob] = [await newTool(), await newAccount()]
  await ada.tool.upload("shared text")
  const other = new Tool(await addMachine(bob.id))
  const response = await other.call("POST", "/blobs/missing", {
    sha256: [sha256("shared text")],
  })
  expect(await response.json()).toEqual({ missing: [sha256("shared text")] })
})

test("undo works after a quiet month", async () => {
  const { tool } = await newTool()
  await tool.push({ [SKILL]: "one" }, 0)
  await tool.push({ [SKILL]: "two" }, 1)
  await age(tool.bagId, 1, 60)
  await age(tool.bagId, 2, 35)
  await tool.push({ [SKILL]: "three" }, 2)

  await tool.restore(2)
  expect(await tool.pull()).toEqual({ [SKILL]: "two" })
  // The first one was replaced 35 days ago.
  expect((await tool.tryRestore(1)).status).toBe(404)
})

test("an account makes a limited number of versions", async () => {
  const { account, tool } = await newTool()
  const other = new Tool(await addMachine(account.id))
  await tool.push({ [SKILL]: "one" }, 0)
  const changeId = randomUUID()
  await tool.push({ [SKILL]: "two" }, 1, changeId)
  // Neither a change of nothing nor a retry is counted.
  await tool.push({ [SKILL]: "two" }, 2)
  await tool.push({ [SKILL]: "two" }, 1, changeId)
  for (const [name, max] of [
    ["versions-hour", 60],
    ["versions-day", 500],
  ] as const) {
    const key = `${name}:${account.id}`
    const [row] = await db
      .select({ count: apiRateLimit.count })
      .from(apiRateLimit)
      .where(eq(apiRateLimit.key, hashCredential(key)))
    expect(row?.count).toBe(2)

    await countTo(key, max)
    for (const response of [
      await other.send([{ path: SKILL, op: "delete" }], 2),
      await tool.tryRestore(1),
    ]) {
      expect(response.status).toBe(429)
      expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0)
      expect((await errorOf(response)).code).toBe("rate_limited")
    }
    expect((await tool.push({ [SKILL]: "two" }, 2)).created).toBe(false)
    await tool.push({ [SKILL]: "two" }, 1, changeId)
    await countTo(key, 2)
  }
  expect(await versionsOf(tool.bagId)).toHaveLength(2)
})

test("the history takes room in the account", async () => {
  const { account, tool } = await newTool()
  await tool.push({ [SKILL]: "one", [NOTES]: "notes" }, 0)
  const before = await storedBytes(account.id, db)
  // The head wins, so all that this adds is a version with a conflict.
  await tool.push({ [SKILL]: "other" }, 0)
  const [version] = await versionOf(tool.bagId, 2)
  const history = JSON.stringify([version?.manifest, version?.conflicts])
  const added = (await storedBytes(account.id, db)) - before
  expect(added).toBeGreaterThan("other".length + history.length)

  // Two changes, so just over the limit.
  await db
    .update(bagChange)
    .set({ storedBytes: PLAN_LIMITS.free.maxAccountBytes / 2 })
    .where(eq(bagChange.bagId, tool.bagId))
  const upload = await tool.upload("more")
  expect((await errorOf(upload)).code).toBe("storage_full")
  const push = await tool.send(tool.changes({ [SKILL]: "notes" }), 0)
  expect((await errorOf(push)).code).toBe("storage_full")
  // Deleting and bringing back go on.
  expect((await tool.push({ [NOTES]: null }, 2)).seq).toBe(3)
  expect((await tool.restore(1)).seq).toBe(4)
})

test("an account far over its room makes no version at all", async () => {
  const { account, tool } = await newTool()
  const slug = `pack-${randomUUID()}`
  await publish(slug, "1.0.0", { "hooks/scripts/a.sh": "a" })
  await tool.push({ [SKILL]: "one", [NOTES]: "notes" }, 0)
  await tool.push({ [SKILL]: "two" }, 1)
  const attempts = [
    () => tool.tryRestore(1),
    () => tool.call("POST", "/packs", { changeId: randomUUID(), slug }),
  ]
  const fill = async (bytes: number) => {
    const others = (await storedBytes(account.id, db)) - "one".length
    await db
      .update(blob)
      .set({ size: bytes - others })
      .where(
        and(eq(blob.accountId, account.id), eq(blob.sha256, sha256("one")))
      )
  }
  const { maxAccountBytes } = PLAN_LIMITS.free

  await fill(2 * maxAccountBytes + 1)
  for (const attempt of attempts) {
    const response = await attempt()
    expect(response.status).toBe(413)
    expect((await errorOf(response)).code).toBe("storage_full")
  }
  expect(await versionsOf(tool.bagId)).toHaveLength(2)
  // What makes no version is still answered.
  expect((await tool.push({ [SKILL]: "two" }, 2)).created).toBe(false)
  expect(await tool.pull()).toEqual({ [SKILL]: "two", [NOTES]: "notes" })
  // Deleting files is the way out, so it always works.
  expect((await tool.push({ [NOTES]: null }, 2)).seq).toBe(3)
  expect(await tool.pull()).toEqual({ [SKILL]: "two" })

  await db
    .update(blob)
    .set({ size: Math.round(1.9 * maxAccountBytes) })
    .where(and(eq(blob.accountId, account.id), eq(blob.sha256, sha256("one"))))
  for (const attempt of attempts) {
    expect((await attempt()).status).toBe(200)
  }
  expect(await versionsOf(tool.bagId)).toHaveLength(5)
})

test("Max has no limit on storage, and Pro has its own again after it", async () => {
  const { account, tool } = await newTool()
  await goPro(account.id, "active", "max")
  await tool.push({ [SKILL]: "one", [NOTES]: "notes" }, 0)
  await tool.push({ [SKILL]: "two" }, 1)
  // More than twice what Pro holds, where even Pro makes no version.
  await db
    .update(blob)
    .set({ size: 2_147_483_647 })
    .where(eq(blob.accountId, account.id))
  const more = 2.1 * PLAN_LIMITS.pro.maxAccountBytes
  expect(await storedBytes(account.id, db)).toBeGreaterThan(more)
  expect((await tool.push({ [SKILL]: "three" }, 2)).seq).toBe(3)
  expect((await tool.restore(1)).seq).toBe(4)
  // The limits of a file and of a bag stay.
  const large = await tool.upload("x".repeat(524_289))
  expect(large.status).toBe(413)

  // Back on Pro nothing is deleted, and nothing is added.
  await endPro(account.id)
  await goPro(account.id)
  expect((await errorOf(await tool.upload("more"))).code).toBe("storage_full")
  const push = await tool.send(tool.changes({ [NOTES]: "one" }), 4)
  expect((await errorOf(push)).code).toBe("storage_full")
  // The answer leaves out the contents, because of the sizes set above.
  expect(Object.keys(await tool.pull()).sort()).toEqual([SKILL, NOTES].sort())
  expect(await storedBytes(account.id, db)).toBeGreaterThan(more)
  // Deleting is the way out.
  expect((await tool.push({ [NOTES]: null }, 4)).seq).toBe(5)
})

test("restoring what the head is already makes no version", async () => {
  const { tool } = await newTool()
  await tool.push({ [SKILL]: "one" }, 0)
  await tool.push({ [SKILL]: "two" }, 1)
  const head = await tool.restore(1)
  expect(head.seq).toBe(3)
  for (const seq of [1, 3]) expect(await tool.restore(seq)).toEqual(head)
  expect(await versionsOf(tool.bagId)).toHaveLength(3)
})

test("a page of the history ends early when its conflicts are large", async () => {
  const { tool } = await newTool()
  for (let seq = 0; seq < 5; seq++) await tool.push({ [SKILL]: `${seq}` }, seq)
  const megabyte = 1024 * 1024
  for (const [seq, length] of [
    [5, 1.5 * megabyte],
    [4, megabyte],
    [3, 3 * megabyte],
  ] as const) {
    const path = "x".repeat(length)
    const conflict: Conflict = {
      path,
      winner: "head",
      kept: null,
      replaced: null,
    }
    await db
      .update(bagVersion)
      .set({ conflicts: [conflict] })
      .where(and(eq(bagVersion.bagId, tool.bagId), eq(bagVersion.seq, seq)))
  }

  const pages: number[][] = []
  let before = ""
  for (;;) {
    const page = await tool.versions(`?limit=100${before}`)
    if (page.length === 0) break
    pages.push(page.map(({ seq }) => seq))
    before = `&before=${page.at(-1)?.seq}`
  }
  // One that is too large on its own is still a page.
  expect(pages).toEqual([[5], [4], [3], [2, 1]])
})

test("a change id stands for one request", async () => {
  const { tool } = await newTool()
  await tool.push({ [SKILL]: "one" }, 0)
  await tool.push({ [SKILL]: "two" }, 1)
  const changeId = randomUUID()
  await tool.push({ [NOTES]: "notes" }, 2, changeId)

  for (const response of [
    await tool.send(tool.changes({ [NOTES]: "one" }), 2, changeId),
    await tool.send(tool.changes({ [NOTES]: "notes" }), 1, changeId),
    await tool.tryRestore(1, { changeId }),
  ]) {
    expect(response.status).toBe(400)
    expect((await errorOf(response)).code).toBe("validation")
  }
  // The order of the fields does not matter.
  const body = { changes: tool.changes({ [NOTES]: "notes" }), baseSeq: 2 }
  const again = await tool.call("POST", "/versions", { ...body, changeId })
  expect(await again.json()).toMatchObject({ seq: 3, created: true })
  expect(await versionsOf(tool.bagId)).toHaveLength(3)
})

test("a version number that no bag can have is refused", async () => {
  const { tool } = await newTool()
  const huge = 9_999_999_999
  for (const response of [
    await tool.call("GET", `/versions?before=${huge}`),
    await tool.tryRestore(huge),
    await tool.send([], huge),
    await tool.send([], 2_147_483_647),
  ]) {
    expect(response.status).toBe(400)
    expect((await errorOf(response)).code).toBe("validation")
  }
})

test("a path that is never synced cannot be put into a bag", async () => {
  const { tool } = await newTool()
  await tool.upload("x")
  for (const path of ["skills/a/.env", "skills/a/node_modules/b.js"]) {
    const files = { [SKILL]: "x", [path]: "x" }
    const response = await tool.send(tool.changes(files), 0)
    expect(response.status).toBe(400)
    expect(await errorOf(response)).toMatchObject({
      code: "validation",
      details: { paths: [path] },
    })
  }
  expect(await versionsOf(tool.bagId)).toEqual([])
})

test("the website can undo while a machine is at its limit", async () => {
  const { account, tool } = await newTool()
  await tool.push({ [SKILL]: "one" }, 0)
  await tool.push({ [SKILL]: "two" }, 1)
  await countTo(`versions-hour:${account.id}`, 60)
  await countTo(`versions-day:${account.id}`, 500)
  expect((await tool.tryRestore(1)).status).toBe(429)

  const website = { accountId: account.id, machineId: null }
  const restore = (seq: number) =>
    versions.restore(website, tool.bagId, seq, {
      changeId: randomUUID(),
      from: "version",
    })
  expect((await restore(1)).seq).toBe(3)
  expect((await restore(2)).seq).toBe(4)

  // It has a limit of its own.
  for (const [name, max] of [
    ["web-versions-hour", 60],
    ["web-versions-day", 200],
  ] as const) {
    await countTo(`${name}:${account.id}`, max)
    await expect(restore(1)).rejects.toMatchObject({ code: "rate_limited" })
    await countTo(`${name}:${account.id}`, 2)
  }
})

test("a change on the website is refused when the bag moved on", async () => {
  const { account, tool } = await newTool()
  await tool.push({ [SKILL]: "one" }, 0)
  await tool.push({ [SKILL]: "two" }, 1)
  const website = { accountId: account.id, machineId: null }
  const undo = { changeId: randomUUID(), from: "version" } as const
  const reset = {
    changeId: randomUUID(),
    baseSeq: 1,
    changes: [{ path: SKILL, op: "reset" as const }],
  }

  for (const change of [
    versions.restore(website, tool.bagId, 1, undo, 1),
    versions.push(website, tool.bagId, reset, 1),
  ]) {
    await expect(change).rejects.toMatchObject({ code: "conflict" })
  }
  expect(await versionsOf(tool.bagId)).toHaveLength(2)

  const done = await versions.restore(website, tool.bagId, 1, undo, 2)
  expect(done.seq).toBe(3)
  // Arriving again it is the same change, though the head has moved.
  expect(await versions.restore(website, tool.bagId, 1, undo, 2)).toEqual(done)
})

test("far over its room an account deletes twenty times a day", async () => {
  const { account, tool } = await newTool()
  const paths = Array.from({ length: 22 }, (_, n) => `hooks/scripts/${n}`)
  await tool.push(Object.fromEntries(paths.map((path) => [path, "x"])), 0)
  await tool.push({ [paths[0] ?? ""]: null }, 1)
  await db
    .update(blob)
    .set({ size: 2 * PLAN_LIMITS.free.maxAccountBytes + 1 })
    .where(eq(blob.accountId, account.id))

  for (let n = 1; n <= 20; n++) {
    await tool.push({ [paths[n] ?? ""]: null }, n + 1)
  }
  const last = [{ path: paths[21] ?? "", op: "delete" as const }]
  const refused = await tool.send(last, 22)
  expect(refused.status).toBe(429)
  expect((await errorOf(refused)).code).toBe("rate_limited")
  expect(await versionsOf(tool.bagId)).toHaveLength(22)

  await db.update(blob).set({ size: 1 }).where(eq(blob.accountId, account.id))
  expect((await tool.send(last, 22)).status).toBe(200)
})

test("an MCP server with a literal credential is refused", async () => {
  const { tool } = await newTool()
  const path = "mcp/database.json"
  const server = (env: object, more?: object) =>
    JSON.stringify({
      name: "database",
      transport: "stdio",
      command: "npx",
      args: ["-y", "database-mcp"],
      env,
      ...more,
    })
  const literal = server({ DB_PASSWORD: "hunter2" })
  // Its content alone does not look like a secret.
  expect((await tool.upload(literal)).status).toBe(204)
  const changes = tool.changes({ [SKILL]: literal, [path]: literal })
  const refused = await tool.send(changes, 0)
  expect(refused.status).toBe(422)
  const { code, details } = await errorOf(refused)
  expect(code).toBe("secret_detected")
  expect(details).toEqual({ paths: [path] })
  expect(JSON.stringify(details)).not.toContain("hunter2")

  // biome-ignore lint/suspicious/noTemplateCurlyInString: a placeholder
  const env = { DB_PASSWORD: "${DATABASE_DB_PASSWORD}", LOG_LEVEL: "debug" }
  await tool.push({ [path]: server(env) }, 0)
  // A key that only a later tool knows is no reason to refuse the file.
  await tool.push({ [path]: server(env, { startupSeconds: 20 }) }, 1)
  // Nor is an empty list, which the rules leave out.
  await tool.push({ [path]: server({}, { args: [] }) }, 2)
})
