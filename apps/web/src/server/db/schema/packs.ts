import type { Manifest, PackTier } from "@agentbag/contract"
import {
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core"
import { bytea, createdAt, id, updatedAt } from "./columns.ts"

/** Our own packs: shared by every account. */
export const pack = pgTable("pack", {
  id: id(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  summary: text("summary").notNull(),
  tier: text("tier").$type<PackTier>().notNull(),
  agents: text("agents").array().notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
})

/** One published state of a pack, never edited. */
export const packRelease = pgTable(
  "pack_release",
  {
    id: id(),
    packId: uuid("pack_id")
      .notNull()
      .references(() => pack.id),
    version: text("version").notNull(),
    manifest: jsonb("manifest").$type<Manifest>().notNull(),
    changelog: text("changelog").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("pack_release_pack_id_version_unique").on(
      table.packId,
      table.version
    ),
  ]
)

export const packBlob = pgTable("pack_blob", {
  sha256: text("sha256").primaryKey(),
  size: integer("size").notNull(),
  bytes: bytea("bytes").notNull(),
  createdAt: createdAt(),
})
