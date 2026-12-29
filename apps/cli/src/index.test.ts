import { spawnSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CLI_NAME } from "@agentbag/contract"
import { expect, test } from "vitest"
import { version } from "../package.json"

const entry = join(import.meta.dirname, "../dist/index.js")

test("the built entry prints its version and exits 0", () => {
  const result = spawnSync(process.execPath, [entry, "--version"], {
    cwd: tmpdir(),
    encoding: "utf8",
  })

  expect(result.stderr).toBe("")
  expect(result.stdout.trim()).toBe(`${CLI_NAME} ${version}`)
  expect(result.status).toBe(0)
})
