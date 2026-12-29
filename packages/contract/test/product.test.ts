import { expect, test } from "vitest"
import { CLI_NAME } from "../src/index.ts"

// https://docs.npmjs.com/cli/configuring-npm/package-json#name
test("CLI_NAME is a valid unscoped npm package name", () => {
  expect(CLI_NAME.length).toBeLessThanOrEqual(214)
  expect(CLI_NAME).toMatch(/^[a-z0-9~-][a-z0-9._~-]*$/)
  expect(["node_modules", "favicon.ico"]).not.toContain(CLI_NAME)
})
