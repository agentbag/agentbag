import postgres from "postgres"
import { runMigrations } from "./src/server/db/migrate.ts"
import { testDatabaseName } from "./test-checkout.ts"

export const testDatabaseUrl =
  process.env.TEST_DATABASE_URL ??
  `postgres://postgres@127.0.0.1:54329/${testDatabaseName}`

/** Next to it, for the tests of a self-hosted server: made anew on every run. */
export const ownServerDatabaseUrl = `${testDatabaseUrl}_own`

/** An empty database that has every migration. */
export async function makeAnew(databaseUrl: string): Promise<void> {
  const url = new URL(databaseUrl)
  const name = url.pathname.slice(1)
  url.pathname = "/postgres"
  const sql = postgres(url.href, { max: 1, onnotice: () => {} })
  await sql.unsafe(`drop database if exists ${name} with (force)`)
  await sql.unsafe(`create database ${name}`)
  await sql.end()
  await runMigrations(databaseUrl)
}

/**
 * Global setup of Playwright. Its server is connected by then, so the database
 * stays as it is.
 */
export default () => runMigrations(testDatabaseUrl)
