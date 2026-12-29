import {
  type FileEntry,
  findPathCollisions,
  isTombstone,
  type Manifest,
  type PackRef,
  PLAN_LIMITS,
  resolveFiles,
} from "@agentbag/contract"
import { and, desc, eq, inArray, max, or, sql } from "drizzle-orm"
import { type Database, db } from "../db"
import { membership, pack, packRelease } from "../db/schema"
import { settings } from "../settings"
import { planFor } from "./entitlements"

export type Release = { slug: string; version: string; manifest: Manifest }

/** Premium packs belong to agentbag.dev. A self-hosted server knows of none. */
const isOffered = settings.selfHosted ? eq(pack.tier, "free") : undefined

/** Every pack with its latest release, and whether the account may add it. */
export async function catalogue(accountId: string) {
  const { paidPacks } = PLAN_LIMITS[await planFor(accountId)]
  const rows = await db
    .selectDistinctOn([pack.slug], {
      slug: pack.slug,
      name: pack.name,
      summary: pack.summary,
      tier: pack.tier,
      agents: pack.agents,
      latestVersion: packRelease.version,
      changelog: packRelease.changelog,
    })
    .from(pack)
    .innerJoin(packRelease, eq(packRelease.packId, pack.id))
    .where(isOffered)
    // Ids are ordered by time.
    .orderBy(pack.slug, desc(packRelease.id))
  return rows.map((row) => ({
    ...row,
    canAdd: paidPacks || row.tier === "free",
  }))
}

/** Every release of a pack, newest first. Packs belong to every account. */
export function releaseHistory(slug: string) {
  return (
    db
      .select({
        version: packRelease.version,
        changelog: packRelease.changelog,
        createdAt: packRelease.createdAt,
      })
      .from(packRelease)
      .innerJoin(pack, eq(pack.id, packRelease.packId))
      .where(and(eq(pack.slug, slug), isOffered))
      // Ids are ordered by time.
      .orderBy(desc(packRelease.id))
  )
}

/** The files of the latest release of each pack, by slug. */
export async function latestManifests() {
  const rows = await db
    .selectDistinctOn([pack.slug], {
      slug: pack.slug,
      manifest: packRelease.manifest,
    })
    .from(pack)
    .innerJoin(packRelease, eq(packRelease.packId, pack.id))
    .where(isOffered)
    .orderBy(pack.slug, desc(packRelease.id))
  return new Map(rows.map(({ slug, manifest }) => [slug, manifest]))
}

/** A pack that a bag is about to hold. `hasRelease` is about the pinned one. */
export async function find({ slug, pin }: PackRef, database: Database) {
  const releases = await database
    .select({ tier: pack.tier, version: packRelease.version })
    .from(pack)
    .innerJoin(packRelease, eq(packRelease.packId, pack.id))
    .where(and(eq(pack.slug, slug), isOffered))
  const [first] = releases
  if (!first) return null
  const hasRelease =
    pin === null || releases.some(({ version }) => version === pin)
  return { tier: first.tier, hasRelease }
}

/** Those of these packs that only Pro may add. */
export async function paidAmong(slugs: string[], database: Database) {
  const rows = await database
    .select({ slug: pack.slug })
    .from(pack)
    .where(and(inArray(pack.slug, slugs), eq(pack.tier, "paid")))
  return new Set(rows.map(({ slug }) => slug))
}

/** When the account went back to Free. `null` on a paid plan, or if it never had one. */
export async function proEnd(accountId: string, database: Database = db) {
  if ((await planFor(accountId, database)) !== "free") return null
  const [row] = await database
    .select({ at: max(membership.proEndedAt) })
    .from(membership)
    .where(eq(membership.accountId, accountId))
  return row?.at ?? null
}

/**
 * The release that each pack of a bag stands for, in the order of the list: the
 * pinned one or the latest. After Pro ended, a paid pack stays at the latest one
 * of that time. Packs belong to every account.
 */
export async function releasesOf(
  accountId: string,
  packs: PackRef[],
  database: Database = db
): Promise<Release[]> {
  if (packs.length === 0) return []
  const end = await proEnd(accountId, database)
  // Published after the end. Nothing is, when there is no end.
  const isLate = sql`(${pack.tier} = 'paid'
    and ${packRelease.createdAt} >= ${end?.toISOString() ?? "infinity"}::timestamptz)`
  const rows = await database
    .selectDistinctOn([pack.slug], {
      slug: pack.slug,
      version: packRelease.version,
      manifest: packRelease.manifest,
    })
    .from(packRelease)
    .innerJoin(pack, eq(pack.id, packRelease.packId))
    .where(
      or(
        ...packs.map(({ slug, pin }) =>
          and(
            eq(pack.slug, slug),
            pin === null ? undefined : eq(packRelease.version, pin)
          )
        )
      )
    )
    // Ids are ordered by time. A late release comes last and the oldest of them
    // first: it counts only when there is no other, so that the files stay.
    .orderBy(
      pack.slug,
      isLate,
      sql`case when ${isLate} then ${packRelease.id} end`,
      desc(packRelease.id)
    )
  const releases = new Map(rows.map((row) => [row.slug, row]))
  return packs.map(({ slug, pin }) => {
    const release = releases.get(slug)
    // Leaving the pack out would delete its files on every machine.
    if (!release) throw new Error(`No release ${pin ?? "at all"} of ${slug}`)
    return release
  })
}

/** A pack's file that cannot be on one disk with the others. */
export type Skipped = { path: string; reason: string; source: string }

/**
 * The files of the packs with the bag's own on top. A pack's path that collides
 * with an own one, or with one of a pack earlier in the list, is left out.
 */
export function layer(releases: Release[], own: Manifest) {
  const placed = Object.keys(own).filter((path) => {
    const entry = own[path]
    return entry && !isTombstone(entry)
  })
  const skipped: Skipped[] = []
  const layers = releases.map(({ slug, manifest }) => {
    const kept = { ...manifest }
    // The bag's own file, or its "deleted" marker, stands for the pack's.
    const mine = new Set(
      Object.keys(manifest).filter((path) => !Object.hasOwn(own, path))
    )
    for (const collision of findPathCollisions([...placed, ...mine])) {
      for (const path of collision.paths) {
        if (!mine.delete(path)) continue
        delete kept[path]
        skipped.push({ path, reason: collision.kind, source: slug })
      }
    }
    placed.push(...mine)
    return kept
  })
  return { files: resolveFiles(layers, own), skipped }
}

/** The files that a bag's packs supply, before the bag's own. */
export function packFilesOf(releases: Release[]): Map<string, FileEntry> {
  return new Map(Object.entries(layer(releases, {}).files))
}
