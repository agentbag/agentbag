import { eq, inArray, lt, sql } from "drizzle-orm"
import { type Database, db, type Transaction } from "../db"
import { apiRateLimit } from "../db/schema"
import { hashCredential } from "./credentials"
import { ServiceError } from "./errors"

/**
 * Counts one more event for a key and answers how many there were in the
 * current window. The window starts with the first event. One statement, so
 * events that arrive at once are all counted.
 */
export async function hit(
  key: string,
  windowSeconds: number,
  database: Database = db
) {
  const { count, expiresAt } = apiRateLimit
  const over = sql`${expiresAt} <= now()`
  const end = sql`now() + make_interval(secs => ${windowSeconds})`
  const [row] = await database
    .insert(apiRateLimit)
    .values({ key: hashCredential(key), count: 1, expiresAt: end })
    .onConflictDoUpdate({
      target: apiRateLimit.key,
      set: {
        count: sql`case when ${over} then 1 else ${count} + 1 end`,
        expiresAt: sql`case when ${over} then ${end} else ${expiresAt} end`,
      },
    })
    .returning({
      count,
      secondsLeft: sql<number>`ceil(extract(epoch from ${expiresAt} - now()))::int`,
    })
  if (!row) throw new Error("The count was not stored")
  if (row.count === 1) await deleteOver(database)
  return row
}

/** Each new window clears away some old ones, so the table stays small. */
async function deleteOver(database: Database) {
  const over = database
    .select({ key: apiRateLimit.key })
    .from(apiRateLimit)
    .where(lt(apiRateLimit.expiresAt, sql`now()`))
    .limit(20)
    .for("update", { skipLocked: true })
  await database.delete(apiRateLimit).where(inArray(apiRateLimit.key, over))
}

/** Lets `max` events of a key pass in each window. */
export async function limit(
  key: string,
  max: number,
  windowSeconds: number,
  database: Database = db
) {
  const { count, secondsLeft } = await hit(key, windowSeconds, database)
  return { allowed: count <= max, retryAfter: secondsLeft }
}

/**
 * `limit` for a transaction that needs several counts: none of the keys passes
 * unless all do, because the caller rolls back. The counts are locked first.
 * Otherwise two callers that each clear away old counts of the other could wait
 * for one another.
 */
export async function limitAll(
  windows: { key: string; max: number; seconds: number }[],
  tx: Transaction
) {
  const keys = windows.map(({ key }) => hashCredential(key))
  await tx
    .select({ key: apiRateLimit.key })
    .from(apiRateLimit)
    .where(inArray(apiRateLimit.key, keys))
    .orderBy(apiRateLimit.key)
    .for("update")
  for (const { key, max, seconds } of windows) {
    const { allowed, retryAfter } = await limit(key, max, seconds, tx)
    if (!allowed) throw rateLimited(retryAfter)
  }
}

/** Takes back one event that turned out not to count. */
export async function giveBack(key: string, database: Database = db) {
  await database
    .update(apiRateLimit)
    .set({ count: sql`greatest(${apiRateLimit.count} - 1, 0)` })
    .where(eq(apiRateLimit.key, hashCredential(key)))
}

/** Starts again from zero. */
export async function forget(key: string, database: Database = db) {
  await database
    .delete(apiRateLimit)
    .where(eq(apiRateLimit.key, hashCredential(key)))
}

export function rateLimited(retryAfter: number) {
  return new ServiceError(
    "rate_limited",
    "Too many requests. Try again later.",
    { retryAfter }
  )
}
