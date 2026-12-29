import { drizzle } from "drizzle-orm/postgres-js"
import postgres from "postgres"
import { settings } from "../settings"
import { keepValuesOutOfErrors } from "./query-errors"

keepValuesOutOfErrors()

export const client = postgres(settings.databaseUrl)
export const db = drizzle({ client })

/** A transaction a caller has open. */
export type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

/** The database, or a transaction a caller has open. */
export type Database = typeof db | Transaction
