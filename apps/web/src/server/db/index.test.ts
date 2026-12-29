import { sql } from "drizzle-orm"
import { afterAll, expect, test } from "vitest"
import { testDatabaseUrl } from "../../../test-database.ts"
import { client, db } from "./index"

afterAll(() => client.end())

test("the test database is PostgreSQL 18 and makes uuidv7 ids", async () => {
  const [row] = await db.execute<{ database: string; id: string }>(
    sql`select current_database() as database, uuidv7() as id`
  )

  expect(row?.database).toBe(new URL(testDatabaseUrl).pathname.slice(1))
  expect(row?.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]/)
})
