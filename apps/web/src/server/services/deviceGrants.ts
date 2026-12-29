import { randomInt } from "node:crypto"
import { and, count, eq, gt, isNull, lt, ne, or } from "drizzle-orm"
import { type Database, db } from "../db"
import { deviceGrant } from "../db/schema"
import { notifyBag } from "../live/notify"
import { sendNotice } from "../mail"
import { lockAccount } from "./accounts"
import { hashCredential, newCredential } from "./credentials"
import { ServiceError } from "./errors"
import * as machines from "./machines"
import { giveBack, limit, rateLimited } from "./rateLimits"

const LIFETIME_SECONDS = 10 * 60
const POLL_SECONDS = 5
/** Requests do not travel equally fast, so a poll may arrive a little early. */
const POLL_LEEWAY_MS = 1000
/** An old grant is kept this long for a tool that still asks about it. */
const KEEP_EXPIRED_MS = 60 * 60 * 1000
/** Sign-ins one address may have open, so nobody fills the table. */
const OPEN_PER_ADDRESS = 20

const WRONG_CODES = 10
const WRONG_CODES_SECONDS = 10 * 60

/** No vowels, so no words, and no letter that looks like a digit. */
const LETTERS = "BCDFGHJKLMNPQRSTVWXZ"

function newUserCode() {
  const letters = Array.from(
    { length: 8 },
    () => LETTERS[randomInt(LETTERS.length)]
  ).join("")
  return formatUserCode(letters)
}

/** Reads a code the way a person types it: any case, with or without dash. */
function formatUserCode(typed: string) {
  const letters = typed.toUpperCase().replace(/[^A-Z]/g, "")
  return `${letters.slice(0, 4)}-${letters.slice(4)}`
}

/** A grant that still waits for its answer. */
function waiting(userCode: string) {
  return and(
    eq(deviceGrant.userCode, formatUserCode(userCode)),
    eq(deviceGrant.state, "pending"),
    gt(deviceGrant.expiresAt, new Date())
  )
}

export async function start(
  { name, ...details }: machines.MachineDetails,
  ipAddress: string | null
) {
  const now = Date.now()
  const unredeemedHere = and(
    ipAddress === null
      ? isNull(deviceGrant.ipAddress)
      : eq(deviceGrant.ipAddress, ipAddress),
    ne(deviceGrant.state, "redeemed")
  )
  await db
    .delete(deviceGrant)
    .where(
      or(
        lt(deviceGrant.expiresAt, new Date(now - KEEP_EXPIRED_MS)),
        and(unredeemedHere, lt(deviceGrant.expiresAt, new Date(now)))
      )
    )
  const [open] = await db
    .select({ total: count() })
    .from(deviceGrant)
    .where(unredeemedHere)
  if ((open?.total ?? 0) >= OPEN_PER_ADDRESS) {
    throw rateLimited(LIFETIME_SECONDS)
  }

  const deviceCode = newCredential()
  const userCode = newUserCode()
  await db.insert(deviceGrant).values({
    ...details,
    machineName: name,
    deviceCodeHash: hashCredential(deviceCode),
    userCode,
    ipAddress,
    pollInterval: POLL_SECONDS,
    expiresAt: new Date(now + LIFETIME_SECONDS * 1000),
  })
  return {
    deviceCode,
    userCode,
    expiresIn: LIFETIME_SECONDS,
    interval: POLL_SECONDS,
  }
}

/** Answers the tool: the machine's credential once, or why there is none. */
export async function poll(deviceCode: string) {
  // The time of a refused poll must be kept, so failures leave the transaction
  // as values and are thrown after it.
  const outcome = await db.transaction(async (tx) => {
    const mine = eq(deviceGrant.deviceCodeHash, hashCredential(deviceCode))
    // The account is locked before the grant, as everywhere else, so nobody
    // waits for somebody who waits for them.
    const [seen] = await tx
      .select({ accountId: deviceGrant.accountId })
      .from(deviceGrant)
      .where(mine)
    if (seen?.accountId) await lockAccount(seen.accountId, tx)
    const [grant] = await tx
      .select()
      .from(deviceGrant)
      .where(mine)
      .for("update")
    const now = new Date()
    if (!grant || grant.state === "redeemed" || grant.expiresAt <= now) {
      return new ServiceError("expired_token", "This code no longer works")
    }
    if (grant.state === "denied") {
      return new ServiceError("access_denied", "The sign-in was refused")
    }

    const wait = grant.pollInterval * 1000 - POLL_LEEWAY_MS
    if (grant.lastPolledAt && +now - +grant.lastPolledAt < wait) {
      const interval = grant.pollInterval + POLL_SECONDS
      await tx
        .update(deviceGrant)
        .set({ lastPolledAt: now, pollInterval: interval })
        .where(mine)
      return new ServiceError("slow_down", "Asked too soon", { interval })
    }
    await tx.update(deviceGrant).set({ lastPolledAt: now }).where(mine)

    // Approved between the two reads: the next poll gets it.
    const justApproved = grant.accountId !== seen?.accountId
    if (grant.state === "pending" || !grant.accountId || justApproved) {
      return new ServiceError("authorization_pending", "Not confirmed yet")
    }
    const { installationId, machineName: name, os, agents, cliVersion } = grant
    const signedIn = await machines.signIn(
      grant.accountId,
      { installationId, name, os, agents, cliVersion },
      grant.ipAddress,
      tx
    )
    if (!signedIn) {
      return new ServiceError(
        "forbidden_plan",
        "Your plan has no room for another machine. Remove one, or upgrade."
      )
    }
    await tx.update(deviceGrant).set({ state: "redeemed" }).where(mine)
    return { ...signedIn, machineName: name }
  })
  if (outcome instanceof ServiceError) throw outcome
  const { machineName, ...signedIn } = outcome
  sendNotice(signedIn.account.email, "machine_added", ` Name: ${machineName}`)
  await notifyBag(signedIn.bagId)
  return signedIn
}

/**
 * Runs a look-up of a code a person typed. An account that tried too many
 * wrong ones gets `rate_limited`, also for a right one. Each try is counted
 * before it runs, so tries at once do not slip through.
 */
async function guess<T>(
  accountId: string,
  lookUp: () => Promise<T>,
  database: Database
) {
  const key = `device-code-guess:${accountId}`
  const { allowed, retryAfter } = await limit(
    key,
    WRONG_CODES,
    WRONG_CODES_SECONDS,
    database
  )
  if (!allowed) throw rateLimited(retryAfter)
  const found = await lookUp()
  if (found) await giveBack(key, database)
  return found
}

/** What the person is about to confirm, or `null` for a code that is over. */
export function describe(accountId: string, userCode: string) {
  return guess(accountId, () => find(userCode), db)
}

async function find(userCode: string) {
  const [grant] = await db
    .select({
      userCode: deviceGrant.userCode,
      machineName: deviceGrant.machineName,
      os: deviceGrant.os,
      agents: deviceGrant.agents,
      cliVersion: deviceGrant.cliVersion,
      ipAddress: deviceGrant.ipAddress,
      createdAt: deviceGrant.createdAt,
      expiresAt: deviceGrant.expiresAt,
    })
    .from(deviceGrant)
    .where(waiting(userCode))
  return grant ?? null
}

async function decide(
  accountId: string,
  userCode: string,
  state: "approved" | "denied",
  database: Database
) {
  const decided = await database
    .update(deviceGrant)
    .set({ state, accountId })
    .where(waiting(userCode))
    .returning({ id: deviceGrant.id })
  return decided.length > 0
}

/** `false` when the code is unknown, over or already decided. */
export function approve(
  accountId: string,
  userCode: string,
  database: Database = db
) {
  const decision = () => decide(accountId, userCode, "approved", database)
  return guess(accountId, decision, database)
}

/** `false` when the code is unknown, over or already decided. */
export function deny(accountId: string, userCode: string) {
  const decision = () => decide(accountId, userCode, "denied", db)
  return guess(accountId, decision, db)
}
