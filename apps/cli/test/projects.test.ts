import { beforeEach, expect, test, vi } from "vitest"
import { FakeServer } from "./fake-server.ts"
import { Machine, skill } from "./machine.ts"

/** Every path that the tool gives to a function for files. */
const touched: string[] = []

/** The same module, which also writes down what it is asked for. */
function watched<T extends object>(module: T): T {
  const functions = Object.entries(module).map(([name, value]) => [
    name,
    typeof value === "function" && !/^[A-Z]/.test(name)
      ? (...args: unknown[]) => {
          touched.push(...args.filter((arg) => typeof arg === "string"))
          return value(...args)
        }
      : value,
  ])
  return { ...module, ...Object.fromEntries(functions) }
}
vi.mock("node:fs/promises", async (original) => watched(await original()))
vi.mock("node:fs", async (original) => watched(await original()))

beforeEach(() => {
  touched.length = 0
})

const inProjects = () =>
  touched.map((path) => path.replaceAll("\\", "/")).filter(isInProject)
const isInProject = (path: string) =>
  /\/code(\/|$)/.test(path) || /\/\.git(\/|$)/.test(path)

test("while memory is off, nothing looks inside a project", async () => {
  const server = new FakeServer()
  await server.edit({ "skills/review/SKILL.md": skill("bag") })
  const a = await Machine.make(server, [".claude", ".codex", ".gemini"])
  const repo = a.path("code/app")
  await a.write(
    "code/app/.git/config",
    '[remote "origin"]\n\turl = https://git.test/ada/app.git\n'
  )
  await a.write(".claude.json", JSON.stringify({ projects: { [repo]: {} } }))
  const folder = `.claude/projects/${repo.replace(/[^a-zA-Z0-9]/g, "-")}/memory`
  await a.write(`${folder}/MEMORY.md`, "A fact.\n")
  touched.length = 0

  // The question about memory is answered with no.
  a.answer = (question) => (question.includes("memory") ? "n" : "y")
  await a.ok("setup")
  for (const agent of ["claude", "codex"]) {
    await a.ok("agents", "off", agent)
    await a.ok("agents", "on", agent)
    server.choose(agent, false)
    await a.ok("sync")
    server.choose(agent, true)
    await a.ok("sync")
  }
  for (const command of ["off", "on"]) await a.ok("parts", command, "skills")
  for (const args of [
    ["status"],
    ["doctor"],
    ["agents"],
    ["parts"],
    ["push"],
    ["pull"],
    ["hook", "session-start"],
    ["hook", "background-sync"],
    ["hook", "session-end"],
    ["hook", "background-push"],
    ["setup"],
  ])
    await a.ok(...args)
  expect(touched).toContain(a.path(".claude.json"))
  expect(inProjects()).toEqual([])

  // The same watch does see it once memory is on.
  await a.ok("parts", "on", "memory")
  expect(inProjects()).not.toEqual([])

  touched.length = 0
  await a.ok("parts", "off", "memory")
  touched.length = 0
  await a.ok("agents", "off", "claude")
  await a.ok("uninstall")
  expect(inProjects()).toEqual([])
})
