import { index, integer, pgTable, text } from "drizzle-orm/pg-core"
import { moment } from "./columns.ts"

/**
 * The counts behind our own limits. Better Auth keeps its counts in
 * `rate_limit` and deletes there what is older than its own longest window.
 */
export const apiRateLimit = pgTable(
  "api_rate_limit",
  {
    /** SHA-256 of what is counted, so no address of a person is kept here. */
    key: text("key").primaryKey(),
    count: integer("count").notNull(),
    expiresAt: moment("expires_at").notNull(),
  },
  (table) => [index("api_rate_limit_expires_at_idx").on(table.expiresAt)]
)
