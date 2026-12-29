import type { PaidPlan } from "@agentbag/contract"
import {
  boolean,
  index,
  pgTable,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core"
import { user } from "./auth.ts"
import { createdAt, id, moment, updatedAt } from "./columns.ts"

/** A Whop membership of an account. Written only by billing. */
export const membership = pgTable(
  "membership",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    whopMembershipId: text("whop_membership_id").notNull().unique(),
    whopProductId: text("whop_product_id").notNull(),
    whopVariantId: text("whop_variant_id").notNull(),
    /** The plan it gives. */
    plan: text("plan").$type<PaidPlan>().notNull().default("pro"),
    /** The plan it changes to when it renews, if another. */
    nextPlan: text("next_plan").$type<PaidPlan>(),
    /** Whop's own word for it. */
    status: text("status").notNull(),
    periodEnd: moment("period_end"),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    /** Whop's time of the state in this row: an older one never replaces it. */
    stateAt: moment("state_at").notNull().defaultNow(),
    /** When its end took the account back to Free. Empty on a paid plan. */
    proEndedAt: moment("pro_ended_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("membership_account_id_idx").on(table.accountId)]
)

/**
 * A membership somebody pays for that names no account of ours. An owner's help
 * is needed: nobody got Pro for it. It goes away once an account is found.
 */
export const unclaimedMembership = pgTable("unclaimed_membership", {
  id: id(),
  whopMembershipId: text("whop_membership_id").notNull().unique(),
  createdAt: createdAt(),
})

/** That a webhook came, not what it said: the body is about a person. */
export const webhookEvent = pgTable(
  "webhook_event",
  {
    id: id(),
    provider: text("provider").notNull(),
    providerEventId: text("provider_event_id").notNull(),
    type: text("type").notNull(),
    /** Set for the events we act on. */
    whopMembershipId: text("whop_membership_id"),
    processedAt: moment("processed_at"),
    createdAt: createdAt(),
  },
  (table) => [
    unique("webhook_event_provider_event_unique").on(
      table.provider,
      table.providerEventId
    ),
  ]
)
