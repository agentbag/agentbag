import { createHash } from "node:crypto"
import { scanForSecrets } from "@agentbag/contract"
import { and, eq, inArray, type SQL, sql, sum } from "drizzle-orm"
import { type Database, db, type Transaction } from "../db"
import { bagChange, bagVersion, blob, packBlob } from "../db/schema"
import { lockAccount } from "./accounts"
import {
  assertWritableBag,
  noSuchBag,
  ownsBag,
  resolve,
  wasHeadAfter,
} from "./bags"
import { historyStart, limitsFor } from "./entitlements"
import { ServiceError } from "./errors"
import { assertWritable } from "./machines"
import type { Author } from "./versions"

/** An answer with contents ends here, counted as the text it is sent as. */
const LARGEST_ANSWER = 8 * 1024 * 1024

function owned(accountId: string, hashes: string[]) {
  return and(eq(blob.accountId, accountId), inArray(blob.sha256, hashes))
}

/**
 * Notes that blobs are needed and answers the sizes of those that are there.
 * The rows stay locked until the transaction ends. The cleanup looks at the
 * time again after it waited for a lock, so it leaves these alone.
 */
export async function stampBlobs(
  accountId: string,
  hashes: string[],
  tx: Transaction
) {
  if (hashes.length === 0) return new Map<string, number>()
  // In one order everywhere, so nobody waits for somebody who waits for them.
  const rows = await tx
    .select({ sha256: blob.sha256, size: blob.size })
    .from(blob)
    .where(owned(accountId, hashes))
    .orderBy(blob.sha256)
    .for("no key update")
  await tx
    .update(blob)
    .set({ lastNeededAt: sql`now()` })
    .where(owned(accountId, hashes))
  return new Map(rows.map(({ sha256, size }) => [sha256, size]))
}

/** Which of these the account has no content for. */
export async function missing(
  accountId: string,
  bagId: string,
  hashes: string[]
) {
  if (!(await ownsBag(accountId, bagId))) throw noSuchBag()
  const wanted = [...new Set(hashes)]
  const stored = await db.transaction((tx) => stampBlobs(accountId, wanted, tx))
  return wanted.filter((hash) => !stored.has(hash))
}

/** How many bytes the account has stored: its contents and its history. */
export async function storedBytes(accountId: string, database: Database) {
  const [contents] = await database
    .select({ total: sum(blob.size).mapWith(Number) })
    .from(blob)
    .where(eq(blob.accountId, accountId))
  const [history] = await database
    .select({ total: sum(bagChange.storedBytes).mapWith(Number) })
    .from(bagChange)
    .where(eq(bagChange.accountId, accountId))
  return (contents?.total ?? 0) + (history?.total ?? 0)
}

export function storageFull() {
  return new ServiceError("storage_full", "Your account has no room left")
}

/**
 * Stores the content of a file. Storing it again changes nothing. `machineId` is
 * `null` for a file that was written on the website.
 */
export async function store(
  { accountId, machineId }: Author,
  bagId: string,
  hash: string,
  bytes: Uint8Array
) {
  if (createHash("sha256").update(bytes).digest("hex") !== hash) {
    throw new ServiceError("hash_mismatch", "The content has another hash")
  }
  const findings = scanForSecrets(bytes)
  if (findings.length > 0) {
    const rules = [...new Set(findings.map(({ rule }) => rule))]
    const message = "The file looks like it holds a secret"
    throw new ServiceError("secret_detected", message, { rules })
  }
  await db.transaction(async (tx) => {
    // Uploads at once are counted one after the other.
    await lockAccount(accountId, tx)
    if (!(await ownsBag(accountId, bagId, tx))) throw noSuchBag()
    if (machineId) await assertWritable(tx, accountId, machineId)
    await assertWritableBag(tx, accountId, bagId)
    if ((await stampBlobs(accountId, [hash], tx)).size > 0) return
    const { maxAccountBytes } = await limitsFor(accountId, tx)
    if (
      maxAccountBytes !== null &&
      (await storedBytes(accountId, tx)) + bytes.length > maxAccountBytes
    ) {
      throw storageFull()
    }
    await tx
      .insert(blob)
      .values({ accountId, sha256: hash, size: bytes.length, bytes })
  })
}

/**
 * A query for the hashes that an account's versions use: those of their files
 * and of what lost in their conflicts. It looks at the head of each bag and at
 * the versions that were the head after `start`, or at all of them.
 */
export function usedBy(
  accountId: string,
  { start, bagId }: { start?: Date; bagId?: string } = {}
): SQL {
  const versions = and(
    eq(bagVersion.accountId, accountId),
    start && wasHeadAfter(start),
    bagId === undefined ? undefined : eq(bagVersion.bagId, bagId)
  )
  return sql`
    select file.value ->> 'sha256' as sha256
    from ${bagVersion} cross join jsonb_each(${bagVersion.manifest}) as file
    where ${versions}
    union
    select conflict.value -> 'replaced' ->> 'sha256'
    from ${bagVersion}
    cross join jsonb_array_elements(${bagVersion.conflicts}) as conflict
    where ${versions}`
}

type Found = { sha256: string; size: number; isPack: boolean }

async function findOwn(accountId: string, where: SQL): Promise<Found[]> {
  const rows = await db
    .select({ sha256: blob.sha256, size: blob.size })
    .from(blob)
    .where(and(eq(blob.accountId, accountId), where))
  return rows.map((row) => ({ ...row, isPack: false }))
}

async function findPacks(hashes: string[]): Promise<Found[]> {
  const rows = await db
    .select({ sha256: packBlob.sha256, size: packBlob.size })
    .from(packBlob)
    .where(inArray(packBlob.sha256, hashes))
  return rows.map((row) => ({ ...row, isPack: true }))
}

/**
 * The contents of a bag that a machine asks for, until the answer is full. The
 * others are in `rest`; one that this bag does not hold is in neither.
 */
export async function read(accountId: string, bagId: string, hashes: string[]) {
  const { files } = await resolve(accountId, bagId)
  const inUse = new Set(Object.values(files).map((file) => file.sha256))
  const wanted = [...new Set(hashes)]
  const current = wanted.filter((hash) => inUse.has(hash))
  const old = wanted.filter((hash) => !inUse.has(hash))
  const found = [
    ...(await findPacks(current)),
    ...(await findOwn(accountId, inArray(blob.sha256, current))),
  ]
  // Reading the whole history is slow, and a pull never needs it.
  if (old.length > 0) {
    const start = await historyStart(accountId)
    const used = usedBy(accountId, { start, bagId })
    const isOld = inArray(blob.sha256, old)
    const inHistory = sql`${isOld} and ${blob.sha256} in (${used})`
    found.push(...(await findOwn(accountId, inHistory)))
  }

  const byHash = new Map(found.map((each) => [each.sha256, each]))
  const taken: Found[] = []
  const rest: string[] = []
  let length = 0
  for (const each of wanted.flatMap((hash) => byHash.get(hash) ?? [])) {
    length += 4 * Math.ceil(each.size / 3)
    if (length > LARGEST_ANSWER) rest.push(each.sha256)
    else taken.push(each)
  }
  return { blobs: await load(accountId, taken), rest }
}

async function load(accountId: string, wanted: Found[]) {
  const hashesOf = (isPack: boolean) =>
    wanted.filter((each) => each.isPack === isPack).map((each) => each.sha256)
  const own = await db
    .select({ sha256: blob.sha256, bytes: blob.bytes })
    .from(blob)
    .where(owned(accountId, hashesOf(false)))
  const packed = await db
    .select({ sha256: packBlob.sha256, bytes: packBlob.bytes })
    .from(packBlob)
    .where(inArray(packBlob.sha256, hashesOf(true)))
  const contents = new Map(
    [...own, ...packed].map(({ sha256, bytes }) => [sha256, bytes])
  )
  return wanted.flatMap(({ sha256 }) => {
    // The cleanup may have taken an old one since it was found.
    const bytes = contents.get(sha256)
    if (!bytes) return []
    return [{ sha256, data: Buffer.from(bytes).toString("base64") }]
  })
}
