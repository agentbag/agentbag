import { sql } from "drizzle-orm"
import { afterAll, expect, test, vi } from "vitest"
import { client, db } from "../db"
import { hideFaults } from "./faults"

afterAll(() => client.end())

test("the browser is not told what failed", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  const run = hideFaults(async (value: string) => {
    await db.execute(sql`select ${value} from missing_table`)
  })
  await expect(run("secret")).rejects.toThrow(
    /^Something went wrong on our side$/
  )
  expect(String(log.mock.calls[0]?.[1])).toContain("missing_table")
  expect(await hideFaults(() => "fine")()).toBe("fine")
  log.mockRestore()
})
