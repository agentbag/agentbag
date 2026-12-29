import { readdirSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "vitest"
import { Handle, RESERVED_HANDLES } from "./handles"

const routes = join(import.meta.dirname, "../routes")

/** The first part of the address that a route file or folder stands for. */
function topLevelNames(folder = routes): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    // A folder like `_app` groups its pages and is not in their addresses.
    if (entry.isDirectory() && entry.name.startsWith("_")) {
      return topLevelNames(join(folder, entry.name))
    }
    const name = entry.name
      .replace(/\.tsx?$/, "")
      .replaceAll("[.]", "\0")
      .split(".")[0]
      ?.replaceAll("\0", ".")
      .replace(/_$/, "")
    return name && !/^(?:_|\$|index$)/.test(name) ? [name] : []
  })
}

test("nobody can take the address of a page of the site", () => {
  const names = topLevelNames()
  expect(names).toEqual(expect.arrayContaining(["bag", "api", "sign-in"]))
  expect(names.filter((name) => !RESERVED_HANDLES.has(name))).toEqual([])
})

test("nobody can take the address of a public file", () => {
  const names = readdirSync(join(import.meta.dirname, "../../public"))
  expect(names).toEqual(expect.arrayContaining(["brand", "favicon.ico"]))
  expect(names.filter((name) => !RESERVED_HANDLES.has(name))).toEqual([])
})

test("nobody can take a name that would pass for ours or a maker's", () => {
  const names = ["agentbag", "claude", "claude-code", "codex", "copilot"]
  const more = ["github", "microsoft", "anthropic", "openai", "whop", "support"]
  for (const name of [...names, ...more, "install", "cli", "security"]) {
    expect(Handle.safeParse(name).success, name).toBe(false)
  }
})

test.each(["ada", "ada-lovelace", "a1b", "x".repeat(30), "42-things"])(
  "%s can be a handle",
  (handle) => expect(Handle.safeParse(handle).success).toBe(true)
)

test.each([
  "ab",
  "x".repeat(31),
  "Ada",
  "ada_l",
  "ada.l",
  "ada l",
  "-ada",
  "ada-",
  "adá",
  "ada\n",
  "../bag",
  "pricing",
  "admin",
  "www",
])("%j cannot be a handle", (handle) =>
  expect(Handle.safeParse(handle).success).toBe(false)
)
