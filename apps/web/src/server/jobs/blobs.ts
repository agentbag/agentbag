import { PLAN_LIMITS } from "@agentbag/contract"
import { and, eq, lt, lte, sql } from "drizzle-orm"
import { union } from "drizzle-orm/pg-core"
import { db } from "../db"
import { bagChange, bagVersion, blob } from "../db/schema"
import { wasHeadAfter } from "../services/bags"
import { storedBytes, usedBy } from "../services/blobs"
import { historyStart, limitsFor } from "../services/entitlements"
import { proEnd } from "../services/packs"

/**
 * An account that uses more than this part of its room keeps only the history
 * that its plan shows.
 */
const ROOMY = 0.8
/** So long after Pro ended nothing goes that Pro would keep. */
const DAYS_TO_RETURN = 60

const daysAgo = (days: number) =>
  new Date(Date.now() - days * 24 * 60 * 60 * 1000)

/**
 * Deletes the versions that were replaced more than a year ago, and then the
 * blobs that no version uses. A year on every plan, so that going Pro gives the
 * older versions back. A blob that somebody asked about in the last day stays:
 * its push may be on the way. Answers how many went. Running it again is
 * harmless. An account that fails is logged, and the others are done before the
 * error is thrown.
 */
export async function removeOldHistory() {
  const isForgotten = lt(blob.lastNeededAt, sql`now() - interval '1 day'`)
  // Every version that may go was replaced by one of at least this age.
  const isOld = lte(bagVersion.createdAt, daysAgo(PLAN_LIMITS.free.historyDays))
  const accounts = await union(
    db.select({ id: blob.accountId }).from(blob).where(isForgotten),
    db.select({ id: bagVersion.accountId }).from(bagVersion).where(isOld)
  )
  const removed = { versions: 0, blobs: 0 }
  let failed = 0
  for (const { id } of accounts) {
    try {
      removed.versions += await removeVersions(id, await keepFrom(id))
      const isUnused = sql`not exists (
        select 1 from (${usedBy(id)}) as used where used.sha256 = ${blob.sha256}
      )`
      const { count } = await db
        .delete(blob)
        .where(and(eq(blob.accountId, id), isForgotten, isUnused))
      removed.blobs += count
    } catch (error) {
      failed++
      console.error(`The history of account ${id} was not cleaned up:`, error)
    }
  }
  if (failed > 0) {
    throw new Error(`The history of ${failed} account(s) was not cleaned up`)
  }
  return removed
}

async function keepFrom(accountId: string) {
  const aYear = daysAgo(PLAN_LIMITS.pro.historyDays)
  // A card that failed for a night must not cost a year of history.
  const end = await proEnd(accountId)
  if (end && end > daysAgo(DAYS_TO_RETURN)) return aYear
  const { maxAccountBytes } = await limitsFor(accountId)
  if (maxAccountBytes === null) return aYear
  if ((await storedBytes(accountId, db)) > maxAccountBytes * ROOMY) {
    return historyStart(accountId)
  }
  return aYear
}

/**
 * Keeps the heads, the versions that were one after `start` and those that one
 * of these brought back. The answers that name a deleted version go with it.
 */
async function removeVersions(accountId: string, start: Date) {
  return db.transaction(async (tx) => {
    const kept = tx.$with("kept").as(
      tx
        .select({
          id: bagVersion.id,
          bagId: bagVersion.bagId,
          restoredSeq: bagVersion.restoredSeq,
        })
        .from(bagVersion)
        .where(and(eq(bagVersion.accountId, accountId), wasHeadAfter(start)))
    )
    const { count } = await tx
      .with(kept)
      .delete(bagVersion)
      .where(
        and(
          eq(bagVersion.accountId, accountId),
          sql`${bagVersion.id} not in (select id from kept)`,
          sql`not exists (
            select 1 from kept where kept.bag_id = ${bagVersion.bagId}
              and kept.restored_seq = ${bagVersion.seq}
          )`
        )
      )
    await tx.delete(bagChange).where(
      and(
        eq(bagChange.accountId, accountId),
        lte(bagChange.createdAt, start),
        sql`not exists (
          select 1 from ${bagVersion}
          where ${bagVersion.bagId} = ${bagChange.bagId}
            and ${bagVersion.seq} = (${bagChange.answer} ->> 'seq')::int
        )`
      )
    )
    return count
  })
}
