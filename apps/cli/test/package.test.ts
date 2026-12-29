import { spawnSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "vitest"

const TOOL = join(import.meta.dirname, "..")
const PUBLIC = join(TOOL, "..", "web", "public")
const read = (path: string) => readFileSync(path, "utf8")
const tool = JSON.parse(read(join(TOOL, "package.json")))

// The installers take this one file out of the package and nothing else.
test("the program is one file that starts by itself", () => {
  expect(readdirSync(join(TOOL, "dist"))).toEqual(["index.js"])
  const program = join(TOOL, tool.bin.agentbag)
  const { stdout } = spawnSync(process.execPath, [program, "--version"], {
    encoding: "utf8",
  })
  expect(stdout).toBe(`agentbag ${tool.version}\n`)
})

test("the licence names every package that is in the program", () => {
  const licence = read(join(TOOL, "LICENSE"))
  const program = read(join(TOOL, "dist", "index.js"))
  const paths = program.matchAll(
    /^\/\/ .*node_modules\/((?:@[^/]+\/)?[^/]+)\//gm
  )
  // Under pnpm the last one is the package, the first its store.
  const names = new Set([...paths].map(([, name]) => name))
  expect(names.size).toBeGreaterThan(0)
  for (const name of names) expect(licence).toContain(`\n${name}\n`)
})

test("the installers pin this version and ask for the same Node.js", () => {
  const sh = read(join(PUBLIC, "install.sh"))
  const ps1 = read(join(PUBLIC, "install.ps1"))
  const [, major, minor] = /^>=(\d+)\.(\d+)\.0$/.exec(tool.engines.node) ?? []
  expect(sh).toContain(`PINNED_VERSION='${tool.version}'`)
  expect(ps1).toContain(`$PinnedVersion = '${tool.version}'`)
  expect(sh).toContain(`NODE_MAJOR=${major}\nNODE_MINOR=${minor}\n`)
  expect(ps1).toContain(`$NodeMinimum = [version]'${major}.${minor}'`)
  const nodeOf = (text: string) => /Node_?Version ?= ?'(.+)'/i.exec(text)?.[1]
  expect(nodeOf(sh)).toBe(nodeOf(ps1))
  // Windows PowerShell 5.1 reads other letters in an old encoding.
  expect(ps1).toMatch(/^[\n -~]*$/)
})
