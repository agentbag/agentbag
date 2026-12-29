import { sql } from "drizzle-orm"
import { customType, timestamp, uuid } from "drizzle-orm/pg-core"

/** A primary key PostgreSQL fills with a time-ordered id. */
export const id = () => uuid("id").primaryKey().default(sql`uuidv7()`)

/** A moment, stored in UTC. */
export const moment = (name: string) => timestamp(name, { withTimezone: true })

export const createdAt = () => moment("created_at").notNull().defaultNow()

export const updatedAt = () =>
  moment("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date())

export const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "bytea",
})
