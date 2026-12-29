import { boolean, integer, pgTable, text, uuid } from "drizzle-orm/pg-core"
import { user } from "./auth.ts"
import { createdAt, updatedAt } from "./columns.ts"

/**
 * Whether the user's agents improve the user's own skills after a session. An
 * account that never changed the setting has no row, and it is off.
 */
export const skillUpdateSetting = pgTable("skill_update_setting", {
  accountId: uuid("account_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull(),
  agents: text("agents").array().notNull(),
  dailyCap: integer("daily_cap").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
})
