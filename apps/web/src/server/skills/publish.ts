import { parseArgs } from "node:util"
import { notInArray, sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/postgres-js"
import postgres from "postgres"
import type { Database } from "../db/index.ts"
import { catalogBlob, catalogSkill } from "../db/schema/index.ts"
import { type CatalogueSkill, collect, type RefusedSkill } from "./collect.ts"
import { mayAskGitHub } from "./github.ts"
import { SOURCES } from "./sources.ts"

/**
 * Makes the catalogue hold these skills and no others. What is in people's bags
 * is their own copy and stays as it is.
 */
export function publish(skills: CatalogueSkill[], database: Database) {
  return database.transaction(async (tx) => {
    // Two that publish at once do so one after the other.
    await tx.execute(sql`lock table ${catalogSkill} in exclusive mode`)
    const ids: string[] = []
    for (const { contents, ...skill } of skills) {
      for (const [sha256, bytes] of contents) {
        await tx
          .insert(catalogBlob)
          .values({ sha256, size: bytes.length, bytes })
          .onConflictDoNothing()
      }
      const { repository, path, ...about } = skill
      const [row] = await tx
        .insert(catalogSkill)
        .values({ repository, path, ...about })
        .onConflictDoUpdate({
          target: [catalogSkill.repository, catalogSkill.path],
          set: { ...about, updatedAt: sql`now()` },
        })
        .returning({ id: catalogSkill.id })
      if (!row) throw new Error("The skill was not stored")
      ids.push(row.id)
    }
    await tx.delete(catalogSkill).where(notInArray(catalogSkill.id, ids))
    await tx.execute(sql`
      delete from ${catalogBlob} where ${catalogBlob.sha256} not in (
        select file.value ->> 'sha256'
        from ${catalogSkill} cross join jsonb_each(${catalogSkill.manifest}) as file
      )`)
  })
}

/**
 * `catalogue:publish [--check]`. Downloads every source at its pinned commit and
 * checks each skill. With `--check` nothing is written, and it needs no database.
 * Where `SKILLS_FROM_GITHUB` is off it asks nobody and leaves all as it is.
 */
async function main() {
  const { values } = parseArgs({ options: { check: { type: "boolean" } } })
  if (!mayAskGitHub()) {
    console.log("SKILLS_FROM_GITHUB is off: the catalogue stays as it is")
    return
  }
  const databaseUrl = process.env.DATABASE_URL
  if (!values.check && !databaseUrl) throw new Error("DATABASE_URL is not set")

  // All are read before the first one is written: a source that does not answer
  // must not take its skills out of the catalogue.
  const skills: CatalogueSkill[] = []
  const refused: RefusedSkill[] = []
  for (const source of SOURCES) {
    const found = await collect(source)
    const { repository, licence } = source
    console.log(`${repository}: ${found.skills.length} skills, ${licence}`)
    skills.push(...found.skills)
    refused.push(...found.refused)
  }
  for (const { repository, path, problems } of refused) {
    console.log([`Left out: ${repository}/${path}`, ...problems].join("\n  "))
  }
  if (skills.length === 0) throw new Error("No skill passed the check")
  if (values.check || !databaseUrl) return

  const client = postgres(databaseUrl, { max: 1, onnotice: () => {} })
  try {
    await publish(skills, drizzle({ client }))
    console.log(`Published ${skills.length} skills`)
  } finally {
    await client.end()
  }
}

if (import.meta.main) await main()
