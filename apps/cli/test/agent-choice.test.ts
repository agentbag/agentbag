import * as fs from "node:fs/promises"
import { sep } from "node:path"
import { AGENTS } from "@agentbag/contract"
import { describe, expect, test } from "vitest"
import { resolveHome } from "../src/home.ts"
import { FakeServer } from "./fake-server.ts"
import { Machine, skill } from "./machine.ts"

const SHARED = ".agents/skills/review/SKILL.md"
const CLAUDE = ".claude/skills/review/SKILL.md"
const BAG = {
  "skills/review/SKILL.md": skill("bag"),
  "instructions/shared.md": "From the bag.\n",
  "mcp/docs.json":
    '{"name":"docs","transport":"http","url":"https://docs.test/mcp"}',
  "hooks/hello.json": '{"name":"hello","event":"stop","command":"echo hello"}',
}
/** What the user has before AgentBag comes. */
const OWN = {
  ".claude/CLAUDE.md": "Claude text.\n",
  ".codex/AGENTS.md": "Codex text.\n",
  ".codex/config.toml":
    '# mine\nmodel = "gpt-5"\n\n[mcp_servers.files]\ncommand = "npx"\n',
  ".codex/auth.json": '{"mine":true}',
  ".agents/skills/own/SKILL.md": skill("own", "own"),
}

/** The files of some folders, by path. */
async function filesOf(machine: Machine, ...folders: string[]) {
  const all = Object.entries(await machine.snapshot())
  return Object.fromEntries(
    all.filter(([path]) => folders.some((each) => path.startsWith(each)))
  )
}

async function withBag() {
  const server = new FakeServer()
  await server.edit(BAG)
  return server
}

describe("switching an agent off", () => {
  test("restores its folder exactly, and touches no other agent", async () => {
    const server = await withBag()
    const a = await Machine.make(server, [".claude", ".codex"])
    for (const [path, text] of Object.entries(OWN)) await a.write(path, text)
    const before = await filesOf(a, ".codex/", ".agents/")
    await a.ok("setup", "--yes")
    expect(await a.read(SHARED)).toBe(skill("bag"))
    expect(await a.read(".codex/config.toml")).toContain("mcp_servers.docs")
    expect(await a.read(".codex/AGENTS.md")).toContain("From the bag.")
    const claude = await filesOf(a, ".claude")
    const { seq, manifest } = server.head()

    server.choose("codex", false)
    await a.ok("sync")

    expect(await filesOf(a, ".codex/", ".agents/")).toEqual(before)
    expect(await filesOf(a, ".claude")).toEqual(claude)
    // Nothing of it was taken for a delete.
    expect(server.head()).toMatchObject({ seq, manifest })
    expect(server.agentReports).toMatchObject([
      { agent: "claude", state: "synced", writtenAt: expect.any(String) },
      { agent: "codex", state: "off" },
    ])

    // Later changes do not reach it, and what is done there is not read.
    await server.edit({ "skills/later/SKILL.md": skill("later", "later") })
    await a.write(".codex/AGENTS.md", "Private.\n")
    await a.ok("sync")
    expect(await a.read(".claude/skills/later/SKILL.md")).not.toBeNull()
    expect(await a.read(".agents/skills/later/SKILL.md")).toBeNull()
    expect(await a.read(".codex/AGENTS.md")).toBe("Private.\n")
    expect(server.text("instructions/codex.md")).toBe("Codex text.\n")
  })

  test.each([
    ["claude", ".claude"],
    ["codex", ".codex"],
    ["copilot", ".copilot"],
  ])("leaves an empty %s as it was", async (agent, folder) => {
    const server = await withBag()
    const a = await Machine.make(server)
    await a.ok("setup", "--yes")
    expect(await filesOf(a, folder)).not.toEqual({})
    await a.ok("agents", "off", agent)
    expect(await filesOf(a, folder)).toEqual({})
  })

  test("keeps the skills that another agent still reads", async () => {
    const server = await withBag()
    const a = await Machine.setUp(server)
    const text = await a.ok("agents", "off", "codex")
    expect(text).toContain("shares with Copilot CLI")
    expect(await a.read(SHARED)).toBe(skill("bag"))
    expect(await a.read(".codex/config.toml")).toBeNull()
    expect(server.agentReports).toContainEqual({
      agent: "codex",
      state: "off",
      sharedWith: ["copilot"],
    })
    await a.ok("agents", "off", "copilot")
    expect(await a.read(SHARED)).toBeNull()
    expect(await a.read(CLAUDE)).toBe(skill("bag"))
  })

  test("keeps what the user edited or added there", async () => {
    const server = await withBag()
    const a = await Machine.setUp(server, {}, [".claude", ".codex"])
    await a.write(SHARED, skill("edited"))
    const config = (await a.read(".codex/config.toml")) ?? ""
    await a.write(".codex/config.toml", `model = "gpt-5"\n${config}`)
    server.choose("codex", false)
    const text = await a.ok("sync")
    expect(text).toContain("Left as it is here")
    expect(await a.read(SHARED)).toBe(skill("edited"))
    expect((await a.read(".codex/config.toml"))?.trim()).toBe('model = "gpt-5"')
    expect(server.text("skills/review/SKILL.md")).toBe(skill("bag"))
    expect(await a.ok("sync")).not.toContain("Left as it is here")
  })

  test("goes on after it failed, and deletes nothing in the bag", async () => {
    const server = await withBag()
    const a = await Machine.setUp(server, {}, [".claude", ".codex"])
    const { seq } = server.head()
    // It cannot be read now, as when another program holds it.
    const file = a.path(".codex/config.toml")
    const text = await fs.readFile(file, "utf8")
    await fs.rm(file)
    await fs.mkdir(file)
    server.choose("codex", false)
    expect(await a.ok("sync")).toContain("config.toml")
    await fs.rmdir(file)
    await fs.writeFile(file, text)
    await a.ok("sync")
    expect((await a.read(".codex/config.toml")) ?? "").not.toContain("docs")
    expect(server.head().seq).toBe(seq)
    await a.ok("agents", "on", "codex")
    expect(server.head().seq).toBe(seq)
    expect(await a.read(SHARED)).toBe(skill("bag"))
  })
})

describe("switching an agent on", () => {
  test("writes the bag into it again", async () => {
    const server = await withBag()
    const a = await Machine.make(server, [".claude", ".codex"])
    for (const [path, text] of Object.entries(OWN)) await a.write(path, text)
    const before = await a.snapshot()
    await a.ok("setup", "--yes")
    const synced = await a.snapshot()
    const { seq } = server.head()
    await a.ok("agents", "off", "codex")
    expect(await a.ok("agents", "on", "codex")).toContain("Codex is on")
    expect(await a.snapshot()).toEqual(synced)
    expect(server.head().seq).toBe(seq)
    await a.ok("uninstall")
    expect(await a.snapshot()).toEqual(before)
  })

  test("an old copy there does not replace the bag's", async () => {
    const server = await withBag()
    const a = await Machine.setUp(server, {}, [".claude", ".codex"])
    await a.ok("agents", "off", "codex")
    await a.write(SHARED, skill("old copy"))
    await a.ok("agents", "on", "codex")
    expect(await a.read(SHARED)).toBe(skill("bag"))
    expect(server.text("skills/review/SKILL.md")).toBe(skill("bag"))
    await a.ok("sync")
    expect(await a.read(SHARED)).toBe(skill("bag"))
    expect(server.text("skills/review/SKILL.md")).toBe(skill("bag"))
    // It is not lost: a copy is on this machine, and an uninstall puts it back.
    await a.ok("uninstall")
    expect(await a.read(SHARED)).toBe(skill("old copy"))
  })

  test("a machine that was away follows at its next sync", async () => {
    const server = await withBag()
    const a = await Machine.setUp(server)
    server.intercept = () => {
      throw new TypeError("fetch failed")
    }
    server.choose("codex", false)
    server.choose("copilot", false)
    expect((await a.run("sync")).code).toBe(1)
    expect(await a.read(".codex/config.toml")).toContain("docs")
    server.choose("copilot", true)
    server.intercept = () => undefined
    await a.ok("hook", "background-sync")
    expect(await a.read(".codex/config.toml")).toBeNull()
    expect(await a.read(".copilot/mcp-config.json")).toContain("docs")
  })
})

describe("what is in an agent's folder when it is switched on", () => {
  const MINE = ".agents/skills/own/SKILL.md"
  const EVERYWHERE = [MINE, ".claude/skills/own/SKILL.md"]
  const versions = (server: FakeServer) =>
    server.bag.versions.map(({ manifest }) => JSON.stringify(manifest))

  /** Codex is off, and its folder has what the user had before setup. */
  async function withCodexOff(files: Record<string, string>) {
    const server = await withBag()
    const a = await Machine.setUp(server, files, [".claude", ".codex"])
    server.choose("codex", false)
    await a.ok("sync")
    return { server, a }
  }

  test.each([
    ["before it is switched on", true],
    ["while it is switched on", false],
  ])(
    "the user's own skill, changed elsewhere %s, stays changed",
    async (_, isKnown) => {
      const { server, a } = await withCodexOff({ [MINE]: skill("v1", "own") })
      await server.edit({ "skills/own/SKILL.md": skill("v2", "own") })
      if (isKnown) await a.ok("sync")
      server.choose("codex", true)
      const { seq } = server.head()
      for (let i = 0; i < 2; i++) {
        const text = await a.ok("sync")
        expect(text).not.toContain("was edited here")
        for (const path of EVERYWHERE)
          expect(await a.read(path)).toBe(skill("v2", "own"))
        expect(server.head().seq).toBe(seq)
      }
    }
  )

  test("the same for an MCP server and for instructions", async () => {
    const { server, a } = await withCodexOff({
      ".codex/config.toml": '[mcp_servers.files]\ncommand = "npx"\n',
      ".codex/AGENTS.md": "Mine v1.\n",
    })
    const files = JSON.parse(server.text("mcp/files.json") ?? "")
    await server.edit({
      "mcp/files.json": JSON.stringify({ ...files, command: "uvx" }),
      "instructions/codex.md": "Mine v2.\n",
    })
    server.choose("codex", true)
    const { seq } = server.head()
    for (let i = 0; i < 2; i++) {
      await a.ok("sync")
      expect(server.head().seq).toBe(seq)
      expect(await a.read(".codex/config.toml")).toContain('"uvx"')
      const text = await a.read(".codex/AGENTS.md")
      expect(text).toContain("Mine v2.")
      expect(text).not.toContain("Mine v1.")
    }
  })

  test.each([
    ["`pull` comes first", {}, ["pull"]],
    ["the machine may only receive", { readOnly: true }, ["sync"]],
    ["the account made too many versions", { retryAfter: 600 }, ["sync"]],
  ])("an old copy does not come back when %s", async (_, state, command) => {
    const { server, a } = await withCodexOff({})
    await a.write(SHARED, skill("old copy"))
    server.choose("codex", true)
    Object.assign(server, state)
    const text = await a.ok(...command)
    expect(text).toContain("a copy of yours is in ~/.agentbag/backup")
    expect(text).not.toContain("so it stays on this machine")
    Object.assign(server, { readOnly: false, retryAfter: 0 })
    for (let i = 0; i < 2; i++) await a.ok("sync")
    expect(server.text("skills/review/SKILL.md")).toBe(skill("bag"))
    expect(await a.read(CLAUDE)).toBe(skill("bag"))
    expect(await a.read(SHARED)).toBe(skill("bag"))
  })

  test.each([
    ["codex", ".codex/AGENTS.md"],
    ["claude", ".claude/CLAUDE.md"],
  ])("private text for %s is not sent", async (agent, file) => {
    const server = await withBag()
    const a = await Machine.setUp(server, {}, [".claude", ".codex"])
    const block = await a.read(file)
    await a.write(file, `${block}\nMy private client is Acme.\n`)
    expect(await a.ok("sync")).toContain("stays on this machine")
    server.choose(agent, false)
    await a.ok("hook", "background-sync")
    server.choose(agent, true)
    for (let i = 0; i < 2; i++) await a.ok("hook", "background-sync")
    expect(server.text(`instructions/${agent}.md`)).toBeUndefined()
    expect(await a.read(file)).toContain("My private client is Acme.")
    expect(await a.read(file)).toContain("From the bag.")
    expect(await a.ok("status")).toContain("stays on this machine")
  })

  test("nor is it when it stands next to text that was sent", async () => {
    const server = await withBag()
    const files = { ".codex/AGENTS.md": "Codex text.\n" }
    const a = await Machine.setUp(server, files, [".claude", ".codex"])
    const block = await a.read(".codex/AGENTS.md")
    await a.write(".codex/AGENTS.md", `${block}\nMy private client is Acme.\n`)
    await a.ok("agents", "off", "codex")
    await a.ok("agents", "on", "codex")
    await a.ok("sync")
    expect(server.text("instructions/codex.md")).toBe("Codex text.\n")
    expect(await a.read(".codex/AGENTS.md")).toContain("Acme")
  })

  test("nothing that came while it was off is sent before setup shows it", async () => {
    const { server, a } = await withCodexOff({})
    const before = versions(server)
    const blobs = server.blobs.size
    await a.write(".agents/skills/fresh/SKILL.md", skill("PRIVATE", "fresh"))
    await a.write(".agents/skills/review/notes.md", "PRIVATE\n")
    await a.write(SHARED, skill("PRIVATE"))
    await a.write(
      ".codex/config.toml",
      '[mcp_servers.fresh]\ncommand = "PRIVATE"\n'
    )
    await a.write(
      ".codex/hooks.json",
      '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo PRIVATE"}]}]}}'
    )
    server.choose("codex", true)
    for (let i = 0; i < 2; i++) await a.ok("hook", "background-sync")
    // Also what is added to it later.
    await a.write(".agents/skills/fresh/more.md", "PRIVATE too\n")
    await a.ok("sync")
    expect(versions(server)).toEqual(before)
    expect(server.blobs.size).toBe(blobs)

    // It is still there, next to what the bag has.
    expect(await a.read(SHARED)).toBe(skill("bag"))
    expect(await a.read(".agents/skills/review/notes.md")).toBe("PRIVATE\n")
    expect(await a.read(".codex/config.toml")).toContain("PRIVATE")
    expect(await a.read(".codex/config.toml")).toContain("docs")
    expect(await a.read(".codex/hooks.json")).toContain("echo PRIVATE")
    const status = await a.ok("status")
    for (const name of ["skills/fresh", "skills/review/notes.md", "mcp/fresh"])
      expect(status).toContain(name)
    expect(status).toContain("agentbag setup")

    // What is new after that is synced as always.
    await a.write(".agents/skills/later/SKILL.md", skill("later", "later"))
    await a.ok("sync")
    expect(server.text("skills/later/SKILL.md")).toBeDefined()

    expect(await a.ok("setup", "--yes")).toMatch(/skills: .*fresh/)
    expect(server.text("skills/fresh/more.md")).toBe("PRIVATE too\n")
    expect(server.text("mcp/fresh.json")).toContain("PRIVATE")
    expect(await a.read(".claude/skills/fresh/SKILL.md")).not.toBeNull()
    expect(await a.ok("status")).not.toContain("skills/fresh")
  })

  test("nor the memory of a project", async () => {
    const server = await withBag()
    const a = await Machine.make(server, [".claude", ".codex"])
    const repo = a.path("code/app")
    await a.write(
      "code/app/.git/config",
      '[remote "origin"]\n\turl = https://git.test/ada/app.git\n'
    )
    await a.write(".claude.json", JSON.stringify({ projects: { [repo]: {} } }))
    const folder = `.claude/projects/${repo.replace(/[^a-zA-Z0-9]/g, "-")}`
    await a.ok("setup", "--yes", "--memory")
    server.choose("claude", false)
    await a.ok("sync")
    await a.write(`${folder}/memory/MEMORY.md`, "PRIVATE\n")
    server.choose("claude", true)
    for (let i = 0; i < 2; i++) await a.ok("sync")
    expect(versions(server).join()).not.toContain("memory/")
    expect(await a.ok("status")).toContain("MEMORY.md")
    await a.ok("setup", "--yes")
    expect(versions(server).join()).toContain("memory/")
  })

  test("nor what could not be read at that moment", async () => {
    const { server, a } = await withCodexOff({})
    await a.write(".codex/config.toml", "is [ not TOML")
    server.choose("codex", true)
    await a.ok("sync")
    await a.write(
      ".codex/config.toml",
      '[mcp_servers.fresh]\ncommand = "PRIVATE"\n'
    )
    for (let i = 0; i < 2; i++) await a.ok("sync")
    expect(server.text("mcp/fresh.json")).toBeUndefined()
    expect(await a.read(".codex/config.toml")).toContain("docs")
  })
})

test("a push follows an agent that was switched off on the website", async () => {
  const server = await withBag()
  const a = await Machine.setUp(server, {}, [".claude", ".codex"])
  server.choose("codex", false)
  await a.write(SHARED, skill("edited"))
  await a.write(".claude/skills/mine/SKILL.md", skill("mine", "mine"))
  await a.ok("push")
  expect(server.text("skills/review/SKILL.md")).toBe(skill("bag"))
  expect(server.text("skills/mine/SKILL.md")).toBeDefined()
})

test("setup does not list the files of an agent that is switched off", async () => {
  const server = await withBag()
  const a = await Machine.setUp(server, {}, [".claude", ".codex"])
  await a.ok("agents", "off", "codex")
  await a.write(".agents/skills/own/SKILL.md", skill("own", "own"))
  const text = await a.ok("setup", "--yes")
  expect(text).toContain("Codex is switched off here")
  expect(text).not.toContain(a.path(".agents"))
  expect(text).not.toContain(a.path(".codex"))
  expect(server.text("skills/own/SKILL.md")).toBeUndefined()
})

test("with every known agent there, each goes off and on alone", async () => {
  const server = await withBag()
  const a = await Machine.make(server, [])
  const { agents } = resolveHome(a.io)
  for (const folder of Object.values(agents))
    await fs.mkdir(folder, { recursive: true })
  // Only this tells Gemini CLI from Antigravity.
  await a.write(".gemini/projects.json", "{}")
  const before = await a.snapshot()
  await a.ok("setup", "--yes")
  const synced = await a.snapshot()
  const { seq } = server.head()

  /** The agent in whose folder a file is: the innermost one. */
  const agentOf = (path: string) =>
    AGENTS.filter((agent) => a.path(path).startsWith(agents[agent] + sep)).sort(
      (one, two) => agents[two].length - agents[one].length
    )[0] ?? (path === ".claude.json" ? "claude" : undefined)
  for (const agent of AGENTS) {
    await a.ok("agents", "off", agent)
    const isOther = ([path]: [string, unknown]) => agentOf(path) !== agent
    const now = Object.entries(await a.snapshot())
    expect(now.filter(isOther), agent).toEqual(
      Object.entries(synced).filter(isOther)
    )
    expect(
      now.filter((file) => !isOther(file)),
      agent
    ).toEqual(Object.entries(before).filter((file) => !isOther(file)))
    await a.ok("agents", "on", agent)
    expect(await a.snapshot(), agent).toEqual(synced)
  }
  expect(server.head().seq).toBe(seq)
  await a.ok("uninstall")
  expect(await a.snapshot()).toEqual(before)
}, 120_000)

describe("the agents command", () => {
  test("lists them, and refuses what it cannot switch", async () => {
    const server = await withBag()
    const a = await Machine.setUp(server, {}, [".claude", ".codex"])
    await a.ok("agents", "off", "Claude Code")
    await fs.mkdir(a.path(".copilot"))
    const text = await a.ok("agents")
    expect(text).toMatch(/^claude \(Claude Code\): off$/m)
    expect(text).toMatch(/^codex \(Codex\): on, last written 20.* UTC$/m)
    expect(text).toMatch(/^copilot \(Copilot CLI\): not set up/m)
    expect(await a.ok("status")).toContain("Claude Code: switched off here")

    for (const [args, message] of [
      [["on", "nobody"], "not an agent this version knows"],
      [["on", "copilot"], "agentbag setup"],
      [["on"], "Use:"],
      [["flip", "codex"], "Use:"],
    ] as const) {
      const { code, text } = await a.run("agents", ...args)
      expect(code).toBe(1)
      expect(text).toContain(message)
    }
    await a.remove(".copilot")
    expect((await a.run("agents", "off", "copilot")).text).toContain(
      "was not found"
    )
  })

  test("another setup keeps the choice and adds a new agent as on", async () => {
    const server = await withBag()
    const a = await Machine.setUp(server, {}, [".claude", ".codex"])
    await a.ok("agents", "off", "codex")
    await fs.mkdir(a.path(".copilot"))
    await a.ok("sync")
    expect(server.agentReports).toContainEqual({
      agent: "copilot",
      state: "new",
    })
    expect(await a.ok("setup", "--yes")).toContain("Codex is switched off")
    expect(await a.read(".codex/hooks.json")).toBeNull()
    expect(await a.read(".copilot/mcp-config.json")).toContain("docs")
  })

  test("without any agent on, status says that nothing syncs by itself", async () => {
    const server = await withBag()
    const a = await Machine.setUp(server, {}, [".codex"])
    await a.ok("agents", "off", "codex")
    expect(await a.ok("status")).toContain("nothing syncs by itself")
    server.choose("codex", true)
    await a.ok("sync")
    expect(await a.read(SHARED)).toBe(skill("bag"))
  })
})

describe("other versions", () => {
  test("a server from before the choice still works", async () => {
    const server = await withBag()
    server.hasAgentChoice = false
    const a = await Machine.setUp(server)
    await a.ok("sync")
    expect((await a.run("agents", "off", "codex")).text).toContain(
      "cannot switch agents"
    )
    expect(await a.read(SHARED)).toBe(skill("bag"))
  })

  test("agents that this version does not know are passed over", async () => {
    const server = await withBag()
    const a = await Machine.setUp(server, {}, [".codex"])
    server.choose("from-the-future", false)
    const config = await a.json(".agentbag/config.json")
    config.consent.agents["from-the-future"] = a.path(".future")
    const ledger = await a.json(".agentbag/ledger.json")
    ledger.ownHooks["from-the-future"] = a.path(".future/hooks.json")
    ledger.writtenAt["from-the-future"] = "2026-12-28T10:00:00.000Z"
    await a.write(".agentbag/config.json", JSON.stringify(config))
    await a.write(".agentbag/ledger.json", JSON.stringify(ledger))

    await a.ok("sync")
    await a.ok("status")
    const after = await a.json(".agentbag/config.json")
    expect(after.installationId).toBe(config.installationId)
    expect(after.consent.agents).toEqual(config.consent.agents)
    expect(server.agentReports).toMatchObject([{ agent: "codex" }])
    expect(server.head().seq).toBe(1)
  })
})
