import { readdir } from "node:fs/promises"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { manifestTag } from "@agentbag/contract"
import { desc, eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/postgres-js"
import postgres from "postgres"
import type { Database } from "../db/index.ts"
import { pack, packBlob, packRelease } from "../db/schema/index.ts"
import { isSelfHosted } from "../edition.ts"
import { PACKS_FOLDER, PackError, type PackSource, readPack } from "./source.ts"

/**
 * Writes a release, which is never changed afterwards. Publishing the same one
 * again changes nothing and answers `false`.
 */
export function publish(source: PackSource, database: Database) {
  const { slug, version, manifest, changelog, files } = source
  const { name, summary, tier, agents } = source
  const about = { name, summary, tier, agents }
  const refuse = (problem: string) => new PackError(slug, [problem])

  return database.transaction(async (tx) => {
    await tx
      .insert(pack)
      .values({ slug, ...about })
      .onConflictDoNothing({ target: pack.slug })
    // The releases of a pack are written one after the other.
    const [row] = await tx
      .select()
      .from(pack)
      .where(eq(pack.slug, slug))
      .for("update")
    if (!row) throw new Error("The pack was not stored")
    const releases = await tx
      .select({ id: packRelease.id, version: packRelease.version })
      .from(packRelease)
      .where(eq(packRelease.packId, row.id))
      .orderBy(desc(packRelease.id))
    const latest = releases[0]

    const known = releases.find((release) => release.version === version)
    if (known) {
      const [published] = await tx
        .select()
        .from(packRelease)
        .where(eq(packRelease.id, known.id))
      const isSame =
        published?.changelog === changelog &&
        (await manifestTag(published.manifest)) ===
          (await manifestTag(manifest))
      const isDescribed =
        known !== latest ||
        (row.name === name &&
          row.summary === summary &&
          row.tier === tier &&
          row.agents.join() === agents.join())
      if (isSame && isDescribed) return false
      throw refuse(
        `${version} is published and never changes: give the change a new version`
      )
    }
    if (latest && !isHigher(version, latest.version)) {
      throw refuse(`the version must be higher than ${latest.version}`)
    }
    if (latest && row.tier === "free" && tier === "paid") {
      throw refuse("a pack that was free stays free")
    }

    await tx.update(pack).set(about).where(eq(pack.id, row.id))
    for (const [path, bytes] of files) {
      const entry = manifest[path]
      if (!entry || !("sha256" in entry)) throw new Error(`${path} has no hash`)
      const { sha256, size } = entry
      await tx
        .insert(packBlob)
        .values({ sha256, size, bytes })
        .onConflictDoNothing()
    }
    await tx
      .insert(packRelease)
      .values({ packId: row.id, version, manifest, changelog })
    return true
  })
}

function isHigher(version: string, than: string) {
  const old = than.split(".").map(Number)
  const parts = version.split(".").map(Number)
  const at = parts.findIndex((part, index) => part !== old[index])
  return at >= 0 && (parts[at] ?? 0) > (old[at] ?? 0)
}

/** `packs:publish [--from <folder>] [slug…]`. Without a slug, every pack. */
async function main(databaseUrl: string) {
  const { values, positionals } = parseArgs({
    options: { from: { type: "string", default: PACKS_FOLDER } },
    allowPositionals: true,
  })
  const folder = resolve(values.from)
  const entries = await readdir(folder, { withFileTypes: true })
  const all = entries.filter((e) => e.isDirectory()).map((e) => e.name)
  const unknown = positionals.filter((slug) => !all.includes(slug))
  if (unknown.length > 0) {
    throw new Error(`No such pack in ${folder}: ${unknown.join(", ")}`)
  }
  const slugs = positionals.length > 0 ? positionals : all.sort()
  // All are checked before the first one is written.
  const sources: PackSource[] = []
  for (const slug of slugs) {
    const source = await readPack(join(folder, slug))
    if (source.tier === "free" || !isSelfHosted(process.env)) {
      sources.push(source)
    } else if (positionals.length > 0) {
      const problem = "premium packs are not part of a self-hosted server"
      throw new PackError(slug, [problem])
    } else {
      console.log(`${slug} is premium and left out`)
    }
  }

  const client = postgres(databaseUrl, { max: 1, onnotice: () => {} })
  try {
    const database = drizzle({ client })
    for (const source of sources) {
      const isNew = await publish(source, database)
      const outcome = isNew ? "published" : "is published already"
      console.log(`${source.slug} ${source.version} ${outcome}`)
    }
  } finally {
    await client.end()
  }
}

if (import.meta.main) {
  const databaseUrl = process.env.DATABASE_URL
  if (!databaseUrl) throw new Error("DATABASE_URL is not set")
  try {
    await main(databaseUrl)
  } catch (error) {
    if (!(error instanceof PackError)) throw error
    console.error(error.message)
    process.exitCode = 1
  }
}
