import type { AgentReport, PartReport } from "@agentbag/contract"
import { sql } from "drizzle-orm"
import {
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core"
import { user } from "./auth.ts"
import { bag } from "./bags.ts"
import { createdAt, id, moment, updatedAt } from "./columns.ts"

export const machine = pgTable(
  "machine",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    bagId: uuid("bag_id").notNull(),
    /** Made once by the tool, so signing in again finds the same row. */
    installationId: uuid("installation_id").notNull(),
    /** SHA-256 of the credential, `null` once the machine signed out. */
    tokenHash: text("token_hash").unique(),
    name: text("name").notNull(),
    /** The user gave it on the website, so the machine's own does not replace it. */
    isNamedByUser: boolean("is_named_by_user").notNull().default(false),
    os: text("os").notNull(),
    agents: text("agents").array().notNull(),
    /** The agents that the user switched off for this machine. */
    agentsOff: text("agents_off").array().notNull().default(sql`'{}'::text[]`),
    /** As the tool last sent it, `null` for a tool from before the choice. */
    agentReports: jsonb("agent_reports").$type<AgentReport[]>(),
    /** The parts that are off here. Memory and plugins are, until a yes. */
    partsOff: text("parts_off")
      .array()
      .notNull()
      .default(sql`'{memory,plugins}'::text[]`),
    /** As the tool last sent it, `null` for a tool from before the parts. */
    partReports: jsonb("part_reports").$type<PartReport[]>(),
    cliVersion: text("cli_version").notNull(),
    lastSyncAt: moment("last_sync_at"),
    /**
     * When it was last used while it was allowed to write. It ranks machines
     * over the plan's limit, so a read-only one that keeps pulling does not
     * push another out.
     */
    activeAt: moment("active_at").notNull().defaultNow(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    foreignKey({
      name: "machine_bag_fk",
      columns: [table.bagId, table.accountId],
      foreignColumns: [bag.id, bag.accountId],
    }),
    // What a bag's versions point at.
    unique("machine_id_account_id_unique").on(table.id, table.accountId),
    unique("machine_account_id_installation_id_unique").on(
      table.accountId,
      table.installationId
    ),
    index("machine_bag_id_idx").on(table.bagId),
  ]
)

export const GRANT_STATES = [
  "pending",
  "approved",
  "denied",
  "redeemed",
] as const

/** One run of the device flow, from the code on screen to the credential. */
export const deviceGrant = pgTable(
  "device_grant",
  {
    id: id(),
    /** SHA-256 of the code the tool polls with. */
    deviceCodeHash: text("device_code_hash").notNull().unique(),
    /** What the person compares and confirms in the browser. */
    userCode: text("user_code").notNull().unique(),
    state: text("state", { enum: GRANT_STATES }).notNull().default("pending"),
    installationId: uuid("installation_id").notNull(),
    machineName: text("machine_name").notNull(),
    os: text("os").notNull(),
    agents: text("agents").array().notNull(),
    cliVersion: text("cli_version").notNull(),
    ipAddress: text("ip_address"),
    /** Who approved or denied it. */
    accountId: uuid("account_id").references(() => user.id, {
      onDelete: "cascade",
    }),
    /** Seconds the tool must leave between two polls. */
    pollInterval: integer("poll_interval").notNull(),
    lastPolledAt: moment("last_polled_at"),
    expiresAt: moment("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index("device_grant_expires_at_idx").on(table.expiresAt),
    index("device_grant_account_id_idx").on(table.accountId),
  ]
)
