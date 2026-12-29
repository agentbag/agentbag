import {
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  uuid,
} from "drizzle-orm/pg-core"
import { user } from "./auth.ts"
import { bag } from "./bags.ts"
import { createdAt, id, updatedAt } from "./columns.ts"

export const AUDIT_KINDS = [
  "signed_in",
  "machine_added",
  "machine_removed",
  "machine_renamed",
  "machines_chosen",
  "bag_deleted",
  "password_changed",
  "two_factor_enabled",
  "two_factor_disabled",
  "backup_codes_replaced",
  "passkey_added",
  "passkey_removed",
  "plan_changed",
] as const
export type AuditKind = (typeof AUDIT_KINDS)[number]

/** What happened to an account's security, shown to its owner. */
export const auditEvent = pgTable(
  "audit_event",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: AUDIT_KINDS }).notNull(),
    details: jsonb("details").$type<Record<string, string>>().notNull(),
    ipAddress: text("ip_address"),
    createdAt: createdAt(),
  },
  // Ids are ordered by time, so this also serves "newest first".
  (table) => [index("audit_event_account_id_idx").on(table.accountId, table.id)]
)

/** The public page of an account that asked for one. */
export const profile = pgTable(
  "profile",
  {
    accountId: uuid("account_id")
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Lower case. */
    handle: text("handle").notNull().unique(),
    publicBagId: uuid("public_bag_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    // Only `public_bag_id` is set to null: see the note in `bags.ts`.
    foreignKey({
      name: "profile_public_bag_fk",
      columns: [table.publicBagId, table.accountId],
      foreignColumns: [bag.id, bag.accountId],
    }).onDelete("set null"),
  ]
)

/** That an account was deleted. Nothing in it leads back to a person. */
export const deletedAccount = pgTable("deleted_account", {
  id: id(),
  /**
   * SHA-256 of the random id it had. Whop goes on reporting its membership until
   * the paid time is over, and those reports are not about somebody unknown.
   */
  accountHash: text("account_hash").notNull().unique(),
  createdAt: createdAt(),
})
