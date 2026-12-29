import { AGENT_NAMES, AGENTS, type Agent } from "@agentbag/contract"
import { describe, expect, test } from "vitest"
import { fake } from "../../../packages/contract/test/fake.ts"
import { editJson, parseJson } from "../src/json-edit.ts"
import { FakeServer } from "./fake-server.ts"
import { Machine, skill } from "./machine.ts"

const $ = (name: string) => `\${${name}}`
/** Whatever a file holds. */
type Json = ReturnType<typeof JSON.parse>

const isWindows = process.platform === "win32"
const APP_DATA = isWindows ? "AppData/Roaming" : ".config"
const URL = "https://docs.test/mcp"

/** What a file of an agent holds for the servers of `BAG`, from its docs. */
type Case = {
  folder: string
  skills?: string
  instructions?: string
  mcp?: string
  /** Where the servers are in that file. */
  at?: string[]
  files?: unknown
  docs?: unknown
  /** The file of its hooks, and what our own hook is there. */
  hooks?: string
  start?: (settings: Json) => unknown
  /** The one for the end of a session, where its docs name that event. */
  end?: (settings: Json) => unknown
  /** What the user has in the settings before, comments included. */
  mine?: Record<string, string>
}

const run = { command: "npx", args: ["-y", "files"] }
const KEY = { FILES_KEY: $("FILES_KEY") }
const TOKEN = { Authorization: `Bearer ${$("DOCS_TOKEN")}` }
const grouped = (event: string) => (settings: Json) =>
  settings.hooks[event][0].hooks[0]

const CASES: Record<Exclude<Agent, "claude" | "codex" | "copilot">, Case> = {
  cursor: {
    folder: ".cursor",
    mcp: ".cursor/mcp.json",
    files: {
      type: "stdio",
      ...run,
      env: { FILES_KEY: "$" + "{env:FILES_KEY}" },
    },
    docs: {
      url: URL,
      headers: { Authorization: "Bearer $" + "{env:DOCS_TOKEN}" },
    },
    hooks: ".cursor/hooks.json",
    start: ({ version, hooks }) => version === 1 && hooks.sessionStart[0],
    end: ({ hooks }) => hooks.sessionEnd[0],
    mine: {
      ".cursor/hooks.json":
        '{"version":1,"hooks":{"stop":[{"command":"echo mine"}]}}',
    },
  },
  grok: {
    folder: ".grok",
    instructions: ".grok/AGENTS.md",
    mcp: ".grok/config.toml",
    hooks: ".grok/hooks/agentbag.json",
    start: grouped("SessionStart"),
    end: grouped("SessionEnd"),
    mine: {
      ".grok/config.toml": '# mine\n[ui]\ntheme = "dark"  # keep\n',
    },
  },
  gemini: {
    folder: ".gemini",
    instructions: ".gemini/GEMINI.md",
    mcp: ".gemini/settings.json",
    files: { ...run, env: KEY },
    docs: { httpUrl: URL, headers: TOKEN },
    hooks: ".gemini/settings.json",
    start: grouped("SessionStart"),
    end: grouped("SessionEnd"),
    mine: { ".gemini/settings.json": '{\n  "ui": { "theme": "GitHub" }\n}\n' },
  },
  antigravity: {
    folder: ".gemini/config",
    instructions: ".gemini/config/AGENTS.md",
    mcp: ".gemini/config/mcp_config.json",
    // It fills in no variables, so a value that needs one is named in a note.
    files: run,
    docs: { serverUrl: URL },
    hooks: ".gemini/config/hooks.json",
    start: ({ agentbag }) => agentbag.SessionStart[0],
    mine: {
      ".gemini/config/hooks.json":
        '{"lint":{"Stop":[{"type":"command","command":"echo mine"}]}}',
    },
  },
  opencode: {
    folder: ".config/opencode",
    instructions: ".config/opencode/AGENTS.md",
    mcp: ".config/opencode/opencode.jsonc",
    at: ["mcp"],
    files: {
      type: "local",
      command: ["npx", "-y", "files"],
      environment: { FILES_KEY: "{env:FILES_KEY}" },
    },
    docs: {
      type: "remote",
      url: URL,
      headers: { Authorization: "Bearer {env:DOCS_TOKEN}" },
    },
    mine: {
      ".config/opencode/opencode.jsonc":
        '{\n  // mine\n  "autoupdate": false, // keep\n}\n',
    },
  },
  devin: {
    folder: `${APP_DATA}/devin`,
    instructions: `${APP_DATA}/devin/AGENTS.md`,
    mcp: `${APP_DATA}/devin/mcp_config.json`,
    files: run,
    docs: { url: URL, transport: "http" },
    hooks: `${APP_DATA}/devin/config.json`,
    start: grouped("SessionStart"),
    end: grouped("SessionEnd"),
    mine: { [`${APP_DATA}/devin/config.json`]: '{"theme_mode":"dark"}' },
  },
  cline: {
    folder: ".cline",
    instructions: ".cline/rules/agentbag.md",
    mcp: ".cline/data/settings/cline_mcp_settings.json",
    files: run,
    docs: { type: "streamableHttp", url: URL },
    mine: { ".cline/rules/mine.md": "Mine.\n" },
  },
  amp: {
    folder: ".config/amp",
    instructions: ".config/amp/AGENTS.md",
    mcp: ".config/amp/settings.json",
    at: ["amp.mcpServers"],
    files: { ...run, env: KEY },
    docs: { url: URL, headers: TOKEN },
    mine: {
      ".config/amp/settings.json":
        '{\n    "amp.notifications.enabled": true\n}\n',
    },
  },
  droid: {
    folder: ".factory",
    instructions: ".factory/AGENTS.md",
    mcp: ".factory/mcp.json",
    files: { type: "stdio", ...run, env: KEY },
    docs: { type: "http", url: URL, headers: TOKEN },
    hooks: ".factory/hooks.json",
    start: ({ SessionStart }) => SessionStart[0].hooks[0],
    end: ({ SessionEnd }) => SessionEnd[0].hooks[0],
    mine: {
      ".factory/hooks.json":
        '{"Stop":[{"hooks":[{"type":"command","command":"echo mine"}]}]}',
    },
  },
  kiro: {
    folder: ".kiro",
    skills: ".kiro/skills",
    instructions: ".kiro/steering/AGENTS.md",
    mcp: ".kiro/settings/mcp.json",
    files: { ...run, env: KEY },
    docs: { url: URL, headers: TOKEN },
    hooks: ".kiro/hooks/agentbag.json",
    start: ({ version, hooks: [hook] }) =>
      version === "v1" && hook.trigger === "SessionStart" && hook.action,
    end: ({ hooks: [, hook] }) => hook.trigger === "SessionEnd" && hook.action,
    mine: { ".kiro/steering/mine.md": "Mine.\n" },
  },
  qwen: {
    folder: ".qwen",
    instructions: ".qwen/QWEN.md",
    mcp: ".qwen/settings.json",
    files: { ...run, env: KEY },
    docs: { httpUrl: URL, headers: TOKEN },
    hooks: ".qwen/settings.json",
    start: grouped("SessionStart"),
    end: grouped("SessionEnd"),
    mine: { ".qwen/settings.json": '{"ui":{"theme":"Dark"}}' },
  },
  goose: {
    folder: isWindows ? "AppData/Roaming/Block/goose/config" : ".config/goose",
    instructions: isWindows
      ? "AppData/Roaming/Block/goose/config/AGENTS.md"
      : ".config/goose/AGENTS.md",
  },
  zed: {
    folder: isWindows ? "AppData/Roaming/Zed" : ".config/zed",
    instructions: isWindows
      ? "AppData/Roaming/Zed/AGENTS.md"
      : ".config/zed/AGENTS.md",
    mcp: isWindows
      ? "AppData/Roaming/Zed/settings.json"
      : ".config/zed/settings.json",
    at: ["context_servers"],
    files: run,
    docs: { url: URL },
    mine: {
      [isWindows
        ? "AppData/Roaming/Zed/settings.json"
        : ".config/zed/settings.json"]:
        '// Zed settings\n{\n  "vim_mode": true,\n  "tabs": { "git_status": true, },\n}\n',
    },
  },
  junie: {
    folder: ".junie",
    instructions: ".junie/AGENTS.md",
    mcp: ".junie/mcp/mcp.json",
    files: run,
    docs: { url: URL },
    hooks: ".junie/config.json",
    start: grouped("SessionStart"),
    end: grouped("SessionEnd"),
  },
}

const BAG = {
  "skills/review/SKILL.md": skill("one"),
  "skills/review/refs/a.md": "a",
  "instructions/shared.md": "Be brief.\n",
  "mcp/files.json": JSON.stringify({
    name: "files",
    transport: "stdio",
    ...run,
    env: KEY,
  }),
  "mcp/docs.json": JSON.stringify({
    name: "docs",
    transport: "http",
    url: URL,
    headers: TOKEN,
  }),
}

async function make(server: FakeServer, agent: keyof typeof CASES) {
  const { folder, mine = {} } = CASES[agent]
  const machine = await Machine.make(server, [])
  await machine.write(`${folder}/mine.txt`, "mine")
  // Only this tells Gemini CLI from Antigravity.
  if (agent === "gemini") await machine.write(".gemini/projects.json", "{}")
  for (const [path, text] of Object.entries(mine))
    await machine.write(path, text)
  return machine
}

const settings = async (machine: Machine, path: string): Promise<Json> =>
  parseJson((await machine.read(path)) ?? "")
const serversOf = async (machine: Machine, { mcp = "", at }: Case) => {
  let value = await settings(machine, mcp)
  for (const key of at ?? ["mcpServers"]) value = value?.[key]
  return value
}

describe.each(Object.keys(CASES) as (keyof typeof CASES)[])("%s", (agent) => {
  const each = CASES[agent]
  const skills = each.skills ?? ".agents/skills"

  test("holds the bag as its docs describe, and gives everything back", async () => {
    const server = new FakeServer()
    await server.edit(BAG)
    const a = await make(server, agent)
    const before = await a.snapshot()
    const said = await a.ok("setup", "--yes")

    expect(await a.read(`${skills}/review/SKILL.md`)).toBe(skill("one"))
    expect(await a.read(`${skills}/review/refs/a.md`)).toBe("a")
    if (each.instructions)
      expect(await a.read(each.instructions)).toContain("Be brief.")
    if (agent === "grok") {
      const toml = await a.read(".grok/config.toml")
      expect(toml).toContain('[ui]\ntheme = "dark"  # keep')
      expect(toml).toContain("[mcp_servers.files]")
      expect(toml).toContain(`"Bearer ${$("DOCS_TOKEN")}"`)
    } else if (each.mcp)
      expect(await serversOf(a, each)).toEqual({
        files: each.files,
        docs: each.docs,
      })
    if (each.hooks && each.start) {
      const own = each.start(await settings(a, each.hooks))
      expect(own).toMatchObject({ type: "command" })
      expect(JSON.stringify(own)).toMatch(/session-start/)
    } else expect(said).toContain("No session hook is written for")
    const written = each.hooks ? ((await a.read(each.hooks)) ?? "") : ""
    if (each.end) {
      const own = each.end(parseJson(written))
      expect(own).toMatchObject({ type: "command" })
      expect(JSON.stringify(own)).toMatch(/session-push/)
    } else expect(written).not.toMatch(/session-push/)
    const { seq } = server.head()
    expect(await a.ok("status")).toContain(`${AGENT_NAMES[agent]}: `)
    expect(await a.ok("doctor")).not.toMatch(/has no sync hook/)

    // A second sync changes nothing on either side.
    const now = await a.snapshot()
    await a.ok("sync")
    expect(await a.snapshot()).toEqual(now)
    expect(server.head().seq).toBe(seq)

    await server.edit({
      "skills/review/SKILL.md": skill("two"),
      "instructions/shared.md": "Be exact.\n",
      "mcp/docs.json": null,
    })
    await a.ok("sync")
    expect(await a.read(`${skills}/review/SKILL.md`)).toBe(skill("two"))
    if (each.instructions)
      expect(await a.read(each.instructions)).toContain("Be exact.")
    if (each.mcp && agent !== "grok")
      expect(Object.keys(await serversOf(a, each))).toEqual(["files"])

    await a.ok("uninstall")
    expect(await a.snapshot()).toEqual(before)
  })

  test("what the user has there reaches another machine", async () => {
    const server = new FakeServer()
    const a = await make(server, agent)
    const secret = fake(40)
    await a.write(`${skills}/own/SKILL.md`, skill("mine", "own"))
    if (each.instructions) await a.write(each.instructions, "My own rules.\n")
    if (agent === "grok")
      await a.write(
        ".grok/config.toml",
        `[mcp_servers.own]\ncommand = "own-mcp"\n[mcp_servers.own.env]\nOWN_KEY = "${secret}"\n`
      )
    else if (each.mcp) {
      const env = agent === "opencode" ? "environment" : "env"
      const entry =
        agent === "opencode"
          ? { type: "local", command: ["own-mcp"], [env]: { OWN_KEY: secret } }
          : { command: "own-mcp", [env]: { OWN_KEY: secret } }
      const text = (await a.read(each.mcp)) ?? ""
      const path = [...(each.at ?? ["mcpServers"]), "own"]
      await a.write(each.mcp, editJson(text, path, entry))
    }
    await a.ok("setup", "--yes")

    for (const bytes of server.blobs.values())
      expect(Buffer.from(bytes).toString()).not.toContain(secret)
    if (each.mcp) {
      expect(JSON.parse(server.text("mcp/own.json") ?? "")).toMatchObject({
        command: "own-mcp",
        env: { OWN_KEY: expect.stringMatching(/^\$\{\w+\}$/) },
      })
      // The secret is still where the user wrote it.
      expect(await a.read(each.mcp)).toContain(secret)
    }
    const b = await make(server, agent)
    await b.ok("setup", "--yes")
    expect(await b.read(`${skills}/own/SKILL.md`)).toBe(skill("mine", "own"))
    if (each.instructions)
      expect(await b.read(each.instructions)).toContain("My own rules.")
    if (each.mcp) expect(await b.read(each.mcp)).toContain("own-mcp")
  })
})

describe("hooks in another form", () => {
  test.each([
    [
      "gemini",
      ".gemini/settings.json",
      '{"hooks":{"BeforeTool":[{"matcher":"run_shell_command","hooks":[{"type":"command","command":"echo hi","timeout":5000}]}]}}',
      "pre-tool-use",
    ],
    [
      "cursor",
      ".cursor/hooks.json",
      '{"version":1,"hooks":{"stop":[{"command":"echo hi","timeout":5}]}}',
      "stop",
    ],
    [
      "droid",
      ".factory/hooks.json",
      '{"Stop":[{"hooks":[{"type":"command","command":"echo hi","timeout":5}]}]}',
      "stop",
    ],
  ] as const)("%s keeps its own", async (agent, path, text, event) => {
    const server = new FakeServer()
    const a = await make(server, agent)
    await a.write(path, text)
    await a.ok("setup", "--yes")
    const name = Object.keys(server.head().manifest).find((each) =>
      each.startsWith("hooks/")
    )
    expect(JSON.parse(server.text(name ?? "") ?? "null")).toMatchObject({
      event,
      command: "echo hi",
      timeoutSec: 5,
      agents: [agent],
    })
    const b = await make(server, agent)
    await b.ok("setup", "--yes")
    expect(await b.read(path)).toContain("echo hi")
    if (agent === "gemini") expect(await b.read(path)).toContain("5000")
    const { seq } = server.head()
    await b.ok("sync")
    expect(server.head().seq).toBe(seq)
  })

  test("a matcher gets the agent's own name for the tool", async () => {
    const server = new FakeServer()
    await server.edit({
      "hooks/check.json":
        '{"name":"check","event":"pre-tool-use","matcher":"Bash","command":"echo check"}',
      "hooks/odd.json":
        '{"name":"odd","event":"pre-tool-use","matcher":"NotebookEdit","command":"echo odd"}',
    })
    const a = await make(server, "gemini")
    await a.ok("setup", "--yes")
    const { hooks } = await settings(a, ".gemini/settings.json")
    expect(hooks.BeforeTool).toMatchObject([{ matcher: "run_shell_command" }])
    expect(await a.read(".gemini/settings.json")).not.toContain("echo odd")
  })
})

describe("two agents in one folder", () => {
  test("Antigravity alone is not taken for Gemini CLI", async () => {
    const server = new FakeServer()
    const a = await Machine.make(server, [])
    await a.write(".gemini/antigravity-cli/settings.json", "{}")
    await a.write(".gemini/GEMINI.md", "Mine.\n")
    await a.ok("setup", "--yes")
    expect(await a.read(".gemini/settings.json")).toBeNull()
    expect(await a.read(".gemini/config/hooks.json")).toContain("session-start")
  })

  test("Gemini CLI off leaves Antigravity to `uninstall`", async () => {
    const server = new FakeServer()
    await server.edit(BAG)
    const a = await make(server, "gemini")
    await a.write(".gemini/antigravity-cli/settings.json", "{}")
    const before = await a.snapshot()
    await a.ok("setup", "--yes")
    const list = await a.read(".gemini/config/mcp_config.json")
    expect(list).toContain("docs")
    server.choose("gemini", false)
    await a.ok("sync")
    expect(await a.read(".gemini/config/mcp_config.json")).toBe(list)
    await a.ok("uninstall")
    expect(await a.snapshot()).toEqual(before)
  })
})

test("an OpenCode server in the older place stays there", async () => {
  const server = new FakeServer()
  const a = await make(server, "opencode")
  const path = ".config/opencode/opencode.jsonc"
  await a.write(path, '{"mcp":{"old":{"type":"local","command":["old"]}}}')
  await a.ok("setup", "--yes")
  await server.edit({
    "mcp/old.json": '{"name":"old","transport":"stdio","command":"newer"}',
  })
  await a.ok("sync")
  expect((await settings(a, path)).mcp).toEqual({
    old: { type: "local", command: ["newer"] },
  })
})

test("an agent that this version does not know is passed over", async () => {
  const server = new FakeServer()
  await server.edit({
    ...BAG,
    "instructions/future.md": "For a later agent.\n",
    "hooks/later.json":
      '{"name":"later","event":"stop","command":"echo later","agents":["future"]}',
  })
  const a = await Machine.setUp(server, {}, [".claude"])
  const change = async (file: string, edit: (value: Json) => void) => {
    const value = await a.json(`.agentbag/${file}`)
    edit(value)
    await a.write(`.agentbag/${file}`, JSON.stringify(value))
  }
  await change("config.json", (config) => {
    config.consent.agents.future = a.path(".future")
    config.off = ["future"]
  })
  await change("ledger.json", (ledger) => {
    ledger.sources[`mcp:future:${a.path(".future/mcp.json")}`] = {
      identity: null,
      items: {},
    }
    ledger.ownHooks.future = a.path(".future/hooks.json")
    ledger.writtenAt.future = "2026-12-28T10:00:00.000Z"
  })
  server.choose("future", false)
  await server.edit({ "instructions/shared.md": "Be exact.\n" })
  for (const command of ["sync", "status", "doctor"]) await a.ok(command)
  expect(await a.read(".claude/CLAUDE.md")).toContain("Be exact.")
  expect(await a.read(".claude/settings.json")).not.toContain("echo later")
  expect((await a.json(".agentbag/config.json")).consent.agents.future).toBe(
    a.path(".future")
  )
  expect(server.text("instructions/future.md")).toBe("For a later agent.\n")
  await a.ok("uninstall")
})

test("every known agent fits into one report to the server", () => {
  // `AgentNames` of the API takes no more.
  expect(AGENTS.length).toBeLessThanOrEqual(20)
})

test.each([
  [
    '{\n  // a\n  "a": 1, // b\n}\n',
    '{\n  // a\n  "a": 1, // b\n  "x": 2,\n}\n',
  ],
  ['{ "u": "http://x/*y*/", }', '{ "u": "http://x/*y*/", "x": 2, }'],
  ["{\n  // only this\n}\n", '{\n  "x": 2\n  // only this\n}\n'],
])("comments and last commas stay in %j", (before, after) => {
  const edited = editJson(before, ["x"], 2)
  expect(edited).toBe(after)
  expect(parseJson(editJson(edited, ["x"], undefined))).toEqual(
    parseJson(before)
  )
})
