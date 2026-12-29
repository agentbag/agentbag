import {
  type FileEntry,
  type Manifest,
  manifestTag,
  OWN_SOURCE,
  type PackRef,
} from "@agentbag/contract"
import { and, asc, eq, ne, type SQL, sql } from "drizzle-orm"
import { type Database, db, type Transaction } from "../db"
import { bag, bagVersion, machine, type SkillOrigins } from "../db/schema"
import { notifyBag } from "../live/notify"
import { lockAccount } from "./accounts"
import * as audit from "./audit"
import { limitsFor, readOnlyBags } from "./entitlements"
import { ServiceError } from "./errors"
import { assertWritable } from "./machines"
import { layer, releasesOf } from "./packs"

const PERSONAL = "personal"

export function noSuchBag() {
  return new ServiceError("not_found", "There is no such bag")
}

function owned(accountId: string, bagId: string) {
  return and(eq(bag.accountId, accountId), eq(bag.id, bagId))
}

/**
 * The bag that a new machine follows: the account's oldest one, which its plan
 * never makes read-only. An account without any gets its personal bag. Calling
 * it again changes nothing.
 */
export async function ensurePersonalBag(
  accountId: string,
  database: Database = db
) {
  const oldest = async () => {
    const [row] = await database
      .select({ id: bag.id })
      .from(bag)
      .where(eq(bag.accountId, accountId))
      .orderBy(asc(bag.createdAt), asc(bag.id))
      .limit(1)
    return row?.id
  }
  const known = await oldest()
  // Its personal bag may be gone: making it again could go over the plan.
  if (known) return known
  await database
    .insert(bag)
    .values({ accountId, name: "Personal", slug: PERSONAL })
    .onConflictDoNothing({ target: [bag.accountId, bag.slug] })
  const made = await oldest()
  if (!made) throw new Error("The personal bag is missing")
  return made
}

export async function ownsBag(
  accountId: string,
  bagId: string,
  database: Database = db
) {
  const rows = await database
    .select({ id: bag.id })
    .from(bag)
    .where(owned(accountId, bagId))
  return rows.length > 0
}

/** Oldest first. */
export async function list(accountId: string) {
  const rows = await db
    .select({
      id: bag.id,
      name: bag.name,
      slug: bag.slug,
      seq: bag.headSeq,
    })
    .from(bag)
    .where(eq(bag.accountId, accountId))
    .orderBy(asc(bag.createdAt), asc(bag.id))
  const readOnly = await readOnlyBags(accountId)
  return rows.map((row) => ({ ...row, readOnly: readOnly.has(row.id) }))
}

/** `machineId` is `null` for a bag made on the website. */
export function create(
  accountId: string,
  machineId: string | null,
  name: string
) {
  return db.transaction(async (tx) => {
    // Bags made at once are counted and named one after the other.
    await lockAccount(accountId, tx)
    if (machineId) await assertWritable(tx, accountId, machineId)
    const { bags: limit } = await limitsFor(accountId, tx)
    const rows = await tx
      .select({ slug: bag.slug })
      .from(bag)
      .where(eq(bag.accountId, accountId))
    if (limit !== null && rows.length >= limit) {
      throw new ServiceError(
        "forbidden_plan",
        "Your plan has no room for another bag"
      )
    }
    const slug = freeSlug(name, new Set(rows.map((row) => row.slug)))
    const [row] = await tx
      .insert(bag)
      .values({ accountId, name, slug })
      .returning({ id: bag.id })
    if (!row) throw new Error("The bag was not stored")
    return { id: row.id, name, slug, seq: 0, readOnly: false }
  })
}

/**
 * The slug stays: people have it in their notes and in commands. A read-only bag
 * may get another name too.
 */
export async function rename(accountId: string, bagId: string, name: string) {
  const rows = await db
    .update(bag)
    .set({ name })
    .where(owned(accountId, bagId))
    .returning({ id: bag.id })
  if (rows.length === 0) throw noSuchBag()
  await notifyBag(bagId)
}

export type RemoveOutcome =
  | { status: "deleted"; name: string }
  /** An account keeps at least one bag. */
  | { status: "last" }
  /** Its machines would have nothing to follow. */
  | { status: "followed"; machines: string[] }

/**
 * Deletes a bag with its history. The nightly cleanup deletes the contents that
 * no other version needs. A read-only bag may go too: that makes room.
 */
export async function remove(
  accountId: string,
  bagId: string
): Promise<RemoveOutcome> {
  const { outcome, left } = await db.transaction(async (tx) => {
    // Two deletions at once must not take the last two bags.
    await lockAccount(accountId, tx)
    // A machine that turns to this bag now waits, and then finds it gone.
    const [found] = await tx
      .select({ name: bag.name })
      .from(bag)
      .where(owned(accountId, bagId))
      .for("update")
    if (!found) throw noSuchBag()
    const [other] = await tx
      .select({ id: bag.id })
      .from(bag)
      .where(and(eq(bag.accountId, accountId), ne(bag.id, bagId)))
      .limit(1)
    if (!other) return { outcome: { status: "last" as const } }
    // Signed-out ones as well: they come back to the bag they followed.
    const followers = await tx
      .select({ name: machine.name })
      .from(machine)
      .where(and(eq(machine.accountId, accountId), eq(machine.bagId, bagId)))
      .orderBy(asc(machine.name))
    if (followers.length > 0) {
      const machines = followers.map(({ name }) => name)
      return { outcome: { status: "followed" as const, machines } }
    }
    await tx.delete(bag).where(owned(accountId, bagId))
    const details = { bag: found.name }
    await audit.record(accountId, "bag_deleted", { details }, tx)
    return {
      outcome: { status: "deleted" as const, name: found.name },
      left: other.id,
    }
  })
  // Nobody can be told about a bag that is gone, so another one stands for it.
  if (left) await notifyBag(left)
  return outcome
}

function freeSlug(name: string, taken: Set<string>) {
  const slug =
    name
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 50)
      .replace(/^-|-$/g, "") || "bag"
  let free = slug
  for (let n = 2; taken.has(free); n++) free = `${slug}-${n}`
  return free
}

/** Holds a bag until the transaction ends, so its versions are made in turn. */
export async function lockBag(
  tx: Transaction,
  accountId: string,
  bagId: string
) {
  const [row] = await tx
    .select({ id: bag.id })
    .from(bag)
    .where(owned(accountId, bagId))
    .for("no key update")
  if (!row) throw noSuchBag()
}

export async function assertWritableBag(
  tx: Transaction,
  accountId: string,
  bagId: string
) {
  if ((await readOnlyBags(accountId, tx)).has(bagId)) {
    throw new ServiceError(
      "forbidden_plan",
      "Your plan has no room for this bag, so it is read-only"
    )
  }
}

/**
 * Whether a version is the head of its bag or was it after `start`: the version
 * that follows it, if there is one, is newer than that. The cleanup may have
 * deleted versions between the two.
 */
export function wasHeadAfter(start: Date): SQL {
  return sql`coalesce((
    select next.created_at from ${bagVersion} as next
    where next.bag_id = ${bagVersion.bagId} and next.seq > ${bagVersion.seq}
    order by next.seq limit 1
  ) > ${start.toISOString()}::timestamptz, true)`
}

/** The newest version of a bag. */
export type Head = {
  seq: number
  /** Not there for a bag without versions. */
  id?: string
  tag: string
  manifest: Manifest
  packs: PackRef[]
  origins: SkillOrigins
}

export async function headOf(
  accountId: string,
  bagId: string,
  database: Database = db
): Promise<Head> {
  const [row] = await database
    .select({
      seq: bag.headSeq,
      version: {
        id: bagVersion.id,
        tag: bagVersion.tag,
        manifest: bagVersion.manifest,
        packs: bagVersion.packs,
        origins: bagVersion.origins,
      },
    })
    .from(bag)
    .leftJoin(
      bagVersion,
      and(
        eq(bagVersion.bagId, bag.id),
        eq(bagVersion.accountId, bag.accountId),
        eq(bagVersion.seq, bag.headSeq)
      )
    )
    .where(owned(accountId, bagId))
  if (!row) throw noSuchBag()
  if (row.version) return { seq: row.seq, ...row.version }
  if (row.seq > 0) throw new Error("The head of a bag is missing")
  const tag = await manifestTag({})
  return { seq: 0, tag, manifest: {}, packs: [], origins: {} }
}

/** The version that a machine has. */
export type Base = { baseSeq?: number; baseId?: string }

/**
 * Whether a machine's version is one of this bag, whose newest one is `headSeq`.
 * It is not after the server went back to a backup: its number is too high, or
 * another version has it by now. One that the cleanup has deleted is known.
 */
export async function isBaseKnown(
  accountId: string,
  bagId: string,
  headSeq: number,
  { baseSeq = 0, baseId }: Base,
  database: Database = db
) {
  if (baseSeq > headSeq) return false
  if (!baseId) return true
  const [row] = await database
    .select({ id: bagVersion.id })
    .from(bagVersion)
    .where(
      and(
        eq(bagVersion.accountId, accountId),
        eq(bagVersion.bagId, bagId),
        eq(bagVersion.seq, baseSeq)
      )
    )
  return !row || row.id === baseId
}

/**
 * What a machine receives: the packs' files with the bag's own on top. `skipped`
 * names the packs' files that are left out because their paths collide.
 */
export async function resolve(accountId: string, bagId: string) {
  const { seq, id, tag, manifest, packs } = await headOf(accountId, bagId)
  const releases = await releasesOf(accountId, packs)
  const { files: resolved, skipped } = layer(releases, manifest)
  const files = Object.fromEntries(
    Object.entries(resolved).map(([path, file]) => [
      path,
      { ...file, source: sourceName(file.source, releases) },
    ])
  ) satisfies Record<string, FileEntry & { source: string }>
  const versions = releases.map(({ slug, version }) => ({ slug, version }))
  // The order of the packs counts too: their instructions are written in it.
  const resolvedTag = await manifestTag(
    resolved,
    versions.map(({ slug, version }) => ({ slug, pin: version }))
  )
  const own = manifest
  const head = { seq, versionId: id, tag, resolvedTag }
  return { ...head, own, packs: versions, files, skipped }
}

function sourceName(source: "own" | number, releases: { slug: string }[]) {
  if (source === "own") return OWN_SOURCE
  const release = releases[source]
  if (!release) throw new Error("A file comes from a pack that is not there")
  return release.slug
}
