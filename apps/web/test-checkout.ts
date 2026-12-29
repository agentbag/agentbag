import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"

/*
 * Which checkout of the repository this is. A second one (a clone made for one
 * piece of work) says so in a `.checkout.json` at its root, which git ignores:
 * `{ "name": "parts", "mainRoot": "C:/path/to/the/main/checkout" }`. It then
 * gets a test database and ports of its own, so its tests can run while the
 * main checkout's do, and uses the PostgreSQL cluster in the main checkout's
 * `.pgdata`.
 */

const root = resolve(import.meta.dirname, "../..")
const file = join(root, ".checkout.json")
const second: { name: string; mainRoot: string } | null = existsSync(file)
  ? JSON.parse(readFileSync(file, "utf8"))
  : null
const hash = createHash("sha256").update(second?.name ?? "")

/** The checkout that holds `.pgdata`. */
export const mainRoot = second ? resolve(second.mainRoot) : root

function databaseName() {
  if (!second) return "agentbag_test"
  const slug = second.name.toLowerCase().replace(/[^a-z0-9]+/g, "_")
  // Short, because the journeys add a suffix and PostgreSQL cuts at 63 bytes.
  return `agentbag_test_${slug.slice(0, 12)}_${hash.copy().digest("hex").slice(0, 8)}`
}

export const testDatabaseName = databaseName()

function portBase() {
  if (process.env.E2E_PORT) return Number(process.env.E2E_PORT)
  if (!second) return 3100
  return 4000 + (hash.copy().digest().readUInt16BE(0) % 1000) * 40
}

const base = portBase()

/** Every port the journeys listen on. */
export const E2E_PORTS = {
  web: base,
  sync: base + 1,
  billing: base + 2,
  packs: base + 3,
  skills: base + 4,
  selfHosted: base + 8,
  smtp: base + 25,
}
