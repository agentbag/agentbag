import type { Manifest } from "@agentbag/contract"
import { integer, jsonb, pgTable, text, unique } from "drizzle-orm/pg-core"
import type { SkillCategory } from "../../../lib/skill-categories.ts"
import { bytea, createdAt, id, updatedAt } from "./columns.ts"

/** Where a skill in a bag was copied from. */
export type SkillOrigin = {
  /** Only a copy of the catalogue is offered what the catalogue has later. */
  from: "catalogue" | "address"
  /** `owner/name` on GitHub. */
  repository: string
  /** Its folder there. Empty for the repository itself. */
  path: string
  commit: string
  /** By its SPDX name. `null` when we found none that we know. */
  licence: string | null
  /** The `manifestTag` of its files as they were copied. */
  tag: string
}
/** By the name of the skill. */
export type SkillOrigins = Record<string, SkillOrigin>

/**
 * Skills of other people that we pinned and checked, shared by every account.
 * Only the script that publishes the catalogue writes here.
 */
export const catalogSkill = pgTable(
  "catalog_skill",
  {
    /** Stays the same when a newer commit is pinned. */
    id: id(),
    repository: text("repository").notNull(),
    path: text("path").notNull(),
    commit: text("commit").notNull(),
    author: text("author").notNull(),
    licence: text("licence").notNull(),
    /** One of ours. "other" until the publisher ran after the update. */
    category: text("category")
      .$type<SkillCategory>()
      .notNull()
      .default("other"),
    name: text("name").notNull(),
    description: text("description").notNull(),
    manifest: jsonb("manifest").$type<Manifest>().notNull(),
    /** The files that a computer can run, by their paths in the skill. */
    scripts: text("scripts").array().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("catalog_skill_repository_path_unique").on(
      table.repository,
      table.path
    ),
  ]
)

export const catalogBlob = pgTable("catalog_blob", {
  sha256: text("sha256").primaryKey(),
  size: integer("size").notNull(),
  bytes: bytea("bytes").notNull(),
  createdAt: createdAt(),
})
