import { expect, test } from "vitest"
import { delaySeconds } from "./password-delay"

test("the delay grows after five failures and stops at 30 seconds", () => {
  const failures = [0, 4, 5, 6, 7, 8, 9, 10, 500]
  expect(failures.map(delaySeconds)).toEqual([0, 0, 1, 2, 4, 8, 16, 30, 30])
})
