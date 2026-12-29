import { expect, test, vi } from "vitest"
import { type PublicContents, remembered } from "./publicBag"

const EMPTY: PublicContents = {
  skills: [],
  moreSkills: 0,
  packs: [],
  mcpServers: [],
  moreMcpServers: 0,
}

test("the pages of 500 handles are remembered, and the oldest goes first", async () => {
  const read = vi.fn(async () => EMPTY)
  const open = (index: number) => remembered(`many-${index}`, "1", read)
  for (let index = 0; index < 501; index++) await open(index)
  await open(500)
  await open(1)
  expect(read).toHaveBeenCalledTimes(501)
  await open(0)
  expect(read).toHaveBeenCalledTimes(502)
})

test("an error is not remembered", async () => {
  const read = vi.fn(async () => EMPTY)
  read.mockRejectedValueOnce(new Error("The database is away"))
  await expect(remembered("failing", "1", read)).rejects.toThrow("away")
  expect(await remembered("failing", "1", read)).toBe(EMPTY)
})
