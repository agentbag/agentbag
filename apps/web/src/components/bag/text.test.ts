import { expect, test } from "vitest"
import { refusalText } from "./text"

test.each([
  ["rate_limited", "Too many changes in the last hour. Try again later."],
  [
    "storage_full",
    "Your account has no room left. Delete files or old bags to make room.",
  ],
  ["conflict", "The bag changed just now. Look at it again, then repeat."],
  [
    "path_collision",
    "Another file has this name with other capital letters, and some computers cannot hold both.",
  ],
  ["invalid_request", "It does not fit with the bag as it is."],
])("a change refused with %s says why", (reason, text) => {
  expect(refusalText(reason)).toBe(text)
})
