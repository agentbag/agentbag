import { expect, test } from "vitest"
import { returnPath } from "./return-path"

test("a page of this site is kept", () => {
  expect(returnPath("/device?code=BCDF-GHJK")).toBe("/device?code=BCDF-GHJK")
})

test.each([
  "https://evil.example",
  "//evil.example",
  "/\\evil.example",
  "/\t/evil.example",
  "javascript:alert(1)",
  "",
  undefined,
  ["/security"],
])("%j leads to the start page", (value) => {
  expect(returnPath(value)).toBe("/bag")
})
