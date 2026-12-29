import { randomUUID } from "node:crypto"
import { PLAN_LIMITS } from "@agentbag/contract"
import { and, eq, inArray } from "drizzle-orm"
import { afterAll, expect, test, vi } from "vitest"
import { client, db } from "../db"
import { bagChange, bagVersion, blob, membership, user } from "../db/schema"
import { stampBlobs, storedBytes } from "../services/blobs"
import {
  addMachine,
  endPro,
  goPro,
  newTool as newToolOfTests,
  sha256,
  Tool,
} from "../testing"
import { removeOldHistory } from "./blobs"

/** The cleanup of this account throws. */
const failing = vi.hoisted(() => ({ accountId: "" }))
vi.mock(import("../services/blobs"), async (load) => {
  const real = await load()
  const usedBy: typeof real.usedBy = (accountId, ...rest) => {
    if (accountId === failing.accountId) throw new Error("Unreadable")
    return real.usedBy(accountId, ...rest)
  }
  return { ...real, usedBy }
})

// Every cleanup goes through all the old accounts of the test database.
vi.setConfig({ testTimeout: 30_000 })
const accounts: string[] = []
async function newTool() {
  const made = await newToolOfTests()
  accounts.push(made.account.id)
  return made
}

afterAll(async () => {
  await db.delete(user).where(inArray(user.id, accounts))
  await client.end()
})

const SKILL = "skills/review/SKILL.md"
const NOTES = "skills/review/notes.md"
const DAY = 24 * 60 * 60 * 1000
const daysAgo = (days: number) => new Date(Date.now() - days * DAY)

/** As if nobody had asked about the account's blobs for two days. */
async function forget(accountId: string) {
  await db
    .update(blob)
    .set({ lastNeededAt: daysAgo(2) })
    .where(eq(blob.accountId, accountId))
}

/** Moves everything that was done to a bag back in time. */
async function ageAll(bagId: string, days: number) {
  const createdAt = daysAgo(days)
  await db
    .update(bagVersion)
    .set({ createdAt })
    .where(eq(bagVersion.bagId, bagId))
  await db
    .update(bagChange)
    .set({ createdAt })
    .where(eq(bagChange.bagId, bagId))
}

/** As if the stored content of this text took this part of Free's room. */
async function fill(accountId: string, text: string, part: number) {
  const size = Math.ceil(PLAN_LIMITS.free.maxAccountBytes * part)
  await db
    .update(blob)
    .set({ size })
    .where(and(eq(blob.accountId, accountId), eq(blob.sha256, sha256(text))))
}

async function seqsOf(bagId: string) {
  const rows = await db
    .select({ seq: bagVersion.seq })
    .from(bagVersion)
    .where(eq(bagVersion.bagId, bagId))
    .orderBy(bagVersion.seq)
  return rows.map(({ seq }) => seq)
}

async function stored(accountId: string, texts: string[]) {
  const rows = await db
    .select({ sha256: blob.sha256 })
    .from(blob)
    .where(eq(blob.accountId, accountId))
  const hashes = new Set(rows.map((row) => row.sha256))
  return texts.filter((text) => hashes.has(sha256(text)))
}

test("the cleanup keeps what the head, the history and conflicts use", async () => {
  const { account, tool } = await newTool()
  await tool.push({ [SKILL]: "ancient", [NOTES]: "head" }, 0)
  await tool.push({ [SKILL]: "in the window" }, 1)
  // The first version was replaced this long ago, the second one is now.
  await ageAll(tool.bagId, 366)
  // The head wins, and "replaced" is only in the conflict.
  await tool.push({ [SKILL]: "replaced" }, 0)
  await tool.push({ [SKILL]: "newest" }, 3)
  await tool.upload("unused")
  await forget(account.id)
  await tool.upload("unused, but asked about today")
  const all = [
    "ancient",
    "head",
    "in the window",
    "replaced",
    "newest",
    "unused",
    "unused, but asked about today",
  ]
  expect(await stored(account.id, all)).toEqual(all)

  await removeOldHistory()

  const kept = all.filter((text) => text !== "ancient" && text !== "unused")
  expect(await stored(account.id, all)).toEqual(kept)
  await removeOldHistory()
  expect(await stored(account.id, all)).toEqual(kept)
})

test("a year is kept on every plan, and less when the room gets short", async () => {
  const [free, full, pro] = [await newTool(), await newTool(), await newTool()]
  await goPro(pro.account.id)
  for (const { account, tool } of [free, full, pro]) {
    await tool.push({ [SKILL]: "before" }, 0)
    await tool.push({ [SKILL]: "head" }, 1)
    await ageAll(tool.bagId, 40)
    await forget(account.id)
  }
  // Counted as 81% of what each plan has room for.
  for (const [{ account }, plan] of [
    [full, "free"],
    [pro, "pro"],
  ] as const) {
    const size = Math.ceil(PLAN_LIMITS[plan].maxAccountBytes * 0.81)
    await db
      .update(blob)
      .set({ size })
      .where(
        and(eq(blob.accountId, account.id), eq(blob.sha256, sha256("head")))
      )
  }

  await removeOldHistory()

  const texts = ["before", "head"]
  expect(await stored(free.account.id, texts)).toEqual(texts)
  expect(await stored(full.account.id, texts)).toEqual(["head"])
  expect(await stored(pro.account.id, texts)).toEqual(texts)

  // Pro gives the older versions back with their contents.
  expect((await free.tool.tryRestore(1)).status).toBe(404)
  await goPro(free.account.id)
  await free.tool.restore(1)
  expect(await free.tool.pull()).toEqual({ [SKILL]: "before" })
})

test("Max keeps a year, however much there is", async () => {
  const { account, tool } = await newTool()
  await goPro(account.id, "active", "max")
  await tool.push({ [SKILL]: "ancient" }, 0)
  await tool.push({ [SKILL]: "one" }, 1)
  await tool.push({ [SKILL]: "head" }, 2)
  await ageAll(tool.bagId, 300)
  await db
    .update(blob)
    .set({ size: 2_147_483_647 })
    .where(eq(blob.accountId, account.id))
  await forget(account.id)
  await removeOldHistory()
  expect(await seqsOf(tool.bagId)).toEqual([1, 2, 3])
  expect(await stored(account.id, ["ancient", "one"])).toHaveLength(2)
})

test("a lapse of Pro takes nothing from the history", async () => {
  const { account, tool } = await newTool()
  await goPro(account.id)
  await tool.push({ [SKILL]: "one" }, 0)
  await tool.push({ [SKILL]: "two" }, 1)
  // A quiet time, longer than what Free shows.
  await ageAll(tool.bagId, 100)
  await forget(account.id)
  await endPro(account.id)

  await removeOldHistory()

  expect((await tool.tryRestore(1)).status).toBe(404)
  await goPro(account.id)
  await tool.restore(1)
  expect(await tool.pull()).toEqual({ [SKILL]: "one" })
})

test("what was replaced after a quiet year is not cleaned up", async () => {
  const { account, tool } = await newTool()
  await tool.push({ [SKILL]: "maintained" }, 0)
  await ageAll(tool.bagId, 400)
  await tool.push({ [SKILL]: "a mistake" }, 1)
  await forget(account.id)

  await removeOldHistory()

  await tool.restore(1)
  expect(await tool.pull()).toEqual({ [SKILL]: "maintained" })
})

test("a blob that a push is about to use is not removed under it", async () => {
  const { account, tool } = await newTool()
  await tool.upload("late")
  await forget(account.id)
  let cleaning: Promise<unknown> | undefined
  await db.transaction(async (tx) => {
    await stampBlobs(account.id, [sha256("late")], tx)
    cleaning = removeOldHistory()
    await new Promise((resolve) => setTimeout(resolve, 300))
  })
  await cleaning

  const mine = and(
    eq(blob.accountId, account.id),
    eq(blob.sha256, sha256("late"))
  )
  expect(await db.select().from(blob).where(mine)).toHaveLength(1)
})

test("old versions go when the room gets short, and give theirs back", async () => {
  const [full, roomy] = [await newTool(), await newTool()]
  const changeId = randomUUID()
  for (const { account, tool } of [full, roomy]) {
    await tool.push({ [SKILL]: "one" }, 0, changeId)
    await tool.push({ [SKILL]: "two" }, 1)
    await tool.push({ [SKILL]: "three" }, 2)
    // The first two were replaced 40 days ago, the third one is now.
    await ageAll(tool.bagId, 40)
    await tool.push({ [SKILL]: "four" }, 3)
    await tool.push({ [SKILL]: "head" }, 4)
    await forget(account.id)
  }
  await fill(full.account.id, "head", 0.81)
  const before = await storedBytes(full.account.id, db)

  await removeOldHistory()

  expect(await seqsOf(roomy.tool.bagId)).toEqual([1, 2, 3, 4, 5])
  const { account, tool } = full
  expect(await seqsOf(tool.bagId)).toEqual([3, 4, 5])
  expect((await tool.versions()).map(({ seq }) => seq)).toEqual([5, 4, 3])
  for (const seq of [1, 2]) {
    expect((await tool.tryRestore(seq)).status).toBe(404)
  }
  // More than the contents: the records of the versions went too.
  const contents = "one".length + "two".length
  const freed = before - (await storedBytes(account.id, db))
  expect(freed).toBeGreaterThan(contents + 200)
  const changes = await db
    .select({ changeId: bagChange.changeId })
    .from(bagChange)
    .where(eq(bagChange.bagId, tool.bagId))
  expect(changes).toHaveLength(3)
  expect(changes).not.toContainEqual({ changeId })
  await tool.restore(3)
  expect(await tool.pull()).toEqual({ [SKILL]: "three" })
})

test("versions older than a year go on every plan, never the head", async () => {
  const { account, tool } = await newTool()
  await goPro(account.id)
  await tool.push({ [SKILL]: "one" }, 0)
  await tool.push({ [SKILL]: "two" }, 1)
  await ageAll(tool.bagId, 366)

  await removeOldHistory()

  expect(await seqsOf(tool.bagId)).toEqual([2])
  expect(await tool.pull()).toEqual({ [SKILL]: "two" })
})

test("a version that a kept one brought back stays, and stays hidden", async () => {
  const { tool } = await newTool()
  for (const [seq, text] of ["one", "two", "three", "four"].entries()) {
    await tool.push({ [SKILL]: text }, seq)
  }
  await tool.restore(2)
  await ageAll(tool.bagId, 400)
  await tool.push({ [SKILL]: "head" }, 5)

  await removeOldHistory()

  // The fifth was the head until now, and it is the second one again.
  expect(await seqsOf(tool.bagId)).toEqual([2, 5, 6])
  expect((await tool.versions()).map(({ seq }) => seq)).toEqual([6, 5])
  expect((await tool.tryRestore(2)).status).toBe(404)
})

test("a machine whose version is gone still syncs and replaces nothing", async () => {
  const { account, tool } = await newTool()
  await tool.push({ [SKILL]: "one", [NOTES]: "notes" }, 0)
  await tool.push({ [SKILL]: "two" }, 1)
  await ageAll(tool.bagId, 400)
  await removeOldHistory()
  expect(await seqsOf(tool.bagId)).toEqual([2])

  const away = new Tool(await addMachine(account.id))
  const added = "skills/other/SKILL.md"
  const changes = { [SKILL]: "edited while away", [added]: "new" }
  const { conflicts } = await away.push(changes, 1)
  expect(conflicts).toMatchObject([{ path: SKILL, winner: "head" }])
  expect(await tool.pull()).toEqual({
    [SKILL]: "two",
    [NOTES]: "notes",
    [added]: "new",
  })
  await tool.restore(3, { path: SKILL, from: "replaced" })
  expect((await tool.pull())[SKILL]).toBe("edited while away")
})

test("for 60 days after Pro ended the history is kept as on Pro", async () => {
  const [lapsed, over] = [await newTool(), await newTool()]
  for (const [{ account, tool }, days] of [
    [lapsed, 59],
    [over, 61],
  ] as const) {
    await goPro(account.id)
    await tool.push({ [SKILL]: "one" }, 0)
    await tool.push({ [SKILL]: "two" }, 1)
    await tool.push({ [SKILL]: "three" }, 2)
    await ageAll(tool.bagId, 100)
    await forget(account.id)
    // More than Free has room for, and little on Pro.
    await fill(account.id, "three", 1.1)
    await endPro(account.id)
    await db
      .update(membership)
      .set({ proEndedAt: daysAgo(days) })
      .where(eq(membership.accountId, account.id))
  }

  await removeOldHistory()

  expect(await seqsOf(lapsed.tool.bagId)).toEqual([1, 2, 3])
  expect(await seqsOf(over.tool.bagId)).toEqual([3])
  await goPro(lapsed.account.id)
  await lapsed.tool.restore(1)
  expect(await lapsed.tool.pull()).toEqual({ [SKILL]: "one" })
})

test("one account that fails does not stop the cleanup of the others", async () => {
  const tools = []
  for (let n = 0; n < 7; n++) tools.push(await newTool())
  for (const { account, tool } of tools) {
    await tool.push({ [SKILL]: "one" }, 0)
    await tool.push({ [SKILL]: "two" }, 1)
    await ageAll(tool.bagId, 400)
    await forget(account.id)
  }
  const [broken, ...healthy] = tools
  if (!broken) throw new Error("No account")
  const logged = vi.spyOn(console, "error").mockImplementation(() => {})
  try {
    failing.accountId = broken.account.id
    await expect(removeOldHistory()).rejects.toThrow(/1 account/)
    expect(logged).toHaveBeenCalledTimes(1)
    expect(String(logged.mock.calls[0]?.[0])).toContain(broken.account.id)
  } finally {
    logged.mockRestore()
    failing.accountId = ""
  }

  for (const { account, tool } of healthy) {
    expect(await seqsOf(tool.bagId)).toEqual([2])
    expect(await stored(account.id, ["one", "two"])).toEqual(["two"])
  }
})
