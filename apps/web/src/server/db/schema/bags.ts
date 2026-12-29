import type {
  Conflict,
  Manifest,
  PackRef,
  VersionKind,
} from "@agentbag/contract"
import {
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core"
import { user } from "./auth.ts"
import { bytea, createdAt, id, moment, updatedAt } from "./columns.ts"
import { machine } from "./machines.ts"
import type { SkillOrigins } from "./skillCatalog.ts"

export const bag = pgTable(
  "bag",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    /** The number of the newest version, 0 while there is none. */
    headSeq: integer("head_seq").notNull().default(0),
    isPublic: boolean("is_public").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("bag_account_id_slug_unique").on(table.accountId, table.slug),
    // What the tables below point at, so a row can never name the bag of
    // another account.
    unique("bag_id_account_id_unique").on(table.id, table.accountId),
  ]
)

/** Numbered per bag, never edited. */
export const bagVersion = pgTable(
  "bag_version",
  {
    id: id(),
    bagId: uuid("bag_id").notNull(),
    accountId: uuid("account_id").notNull(),
    seq: integer("seq").notNull(),
    parentSeq: integer("parent_seq"),
    kind: text("kind").$type<VersionKind>().notNull(),
    tag: text("tag").notNull(),
    manifest: jsonb("manifest").$type<Manifest>().notNull(),
    packs: jsonb("packs").$type<PackRef[]>().notNull(),
    conflicts: jsonb("conflicts").$type<Conflict[]>().notNull(),
    /** Where the bag's own skills that somebody else wrote come from. */
    origins: jsonb("origins").$type<SkillOrigins>().notNull().default({}),
    /** The version an `undo` brought back. */
    restoredSeq: integer("restored_seq"),
    message: text("message"),
    /** `null` for a change made on the website or by a removed machine. */
    machineId: uuid("machine_id"),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: "bag_version_bag_fk",
      columns: [table.bagId, table.accountId],
      foreignColumns: [bag.id, bag.accountId],
    }).onDelete("cascade"),
    // Drizzle cannot say that only `machine_id` is set to null, because
    // `account_id` may not be. The migration says it by hand, and so must every
    // later one that touches this constraint.
    foreignKey({
      name: "bag_version_machine_fk",
      columns: [table.machineId, table.accountId],
      foreignColumns: [machine.id, machine.accountId],
    }).onDelete("set null"),
    unique("bag_version_bag_id_seq_unique").on(table.bagId, table.seq),
    index("bag_version_machine_id_idx").on(table.machineId),
  ]
)

/**
 * The answer given to each accepted change, so a retry gets the same one. Kept
 * as long as the version it names.
 */
export const bagChange = pgTable(
  "bag_change",
  {
    bagId: uuid("bag_id").notNull(),
    changeId: uuid("change_id").notNull(),
    accountId: uuid("account_id").notNull(),
    answer: jsonb("answer").notNull(),
    /** Of the operation and its body: an id stands for one request only. */
    requestHash: text("request_hash"),
    /** What the answer and the version it made take in this database. */
    storedBytes: integer("stored_bytes").notNull().default(0),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.bagId, table.changeId] }),
    index("bag_change_account_id_stored_bytes_idx").on(
      table.accountId,
      table.storedBytes
    ),
    foreignKey({
      name: "bag_change_bag_fk",
      columns: [table.bagId, table.accountId],
      foreignColumns: [bag.id, bag.accountId],
    }).onDelete("cascade"),
  ]
)

/** File contents, kept per account so nobody can test what another one has. */
export const blob = pgTable(
  "blob",
  {
    accountId: uuid("account_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    sha256: text("sha256").notNull(),
    size: integer("size").notNull(),
    bytes: bytea("bytes").notNull(),
    lastNeededAt: moment("last_needed_at").notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.sha256] }),
    index("blob_last_needed_at_idx").on(table.lastNeededAt),
  ]
)
