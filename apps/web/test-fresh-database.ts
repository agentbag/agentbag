import { runMigrations } from "./src/server/db/migrate.ts"
import { makeAnew, testDatabaseUrl } from "./test-database.ts"

/**
 * Global setup of Vitest: every run starts empty. The rows that earlier runs
 * left behind slow down each test that runs a job over all accounts, until it
 * passes its time limit. A database named by TEST_DATABASE_URL is somebody's
 * own and is only migrated.
 */
export default () =>
  process.env.TEST_DATABASE_URL
    ? runMigrations(testDatabaseUrl)
    : makeAnew(testDatabaseUrl)
