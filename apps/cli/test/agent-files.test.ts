import {
  AGENT_INFO,
  AGENT_NAMES,
  AGENTS,
  PROVEN_AGENTS,
} from "@agentbag/contract"
import { describe, expect, test } from "vitest"
import { fake } from "../../../packages/contract/test/fake.ts"
import { editJson, parseJson } from "../src/json-edit.ts"
import { FakeServer } from "./fake-server.ts"
import { Machine } from "./machine.ts"

/*
 * What a user's own files say to their agent has to mean the same after setup.
 * The expected files are written out by hand from the makers' docs.
 */

type Json = ReturnType<typeof JSON.parse>
const isWindows = process.platform === "win32"
const DEVIN = isWindows ? "AppData/Roaming/devin" : ".config/devin"
const ZED = isWindows ? "AppData/Roaming/Zed" : ".config/zed"

const jsonc = async (machine: Machine, path: string): Promise<Json> =>
  parseJson((await machine.read(path)) ?? "")
const hook = (command: string) => ({
  hooks: [{ type: "command", command }],
})
const server = (name: string) =>
  JSON.stringify({ name, transport: "stdio", command: `run-${name}` })
const hooksIn = (bag: FakeServer) =>
  Object.keys(bag.head().manifest)
    .filter((path) => /^hooks\/[^/]+\.json$/.test(path))
    .map((path) => JSON.parse(bag.text(path) ?? "null"))

describe("Factory Droid's hooks", () => {
  const STOP = JSON.stringify({
    name: "done",
    event: "stop",
    command: "echo bag",
  })
  const guard = { PreToolUse: [{ matcher: "Execute", ...hook("guard") }] }

  /**
   * What Droid runs by its docs: `hooks/hooks.json` counts only while there is
   * no `hooks.json`, and an event there replaces the one in `settings.json`.
   */
  const running = async (a: Machine, event: string): Promise<string[]> => {
    const first =
      (await a.read(".factory/hooks.json")) ??
      (await a.read(".factory/hooks/hooks.json"))
    const settings = await jsonc(a, ".factory/settings.json")
    const groups =
      (first ? parseJson(first) : ({} as Json))[event] ??
      settings?.hooks?.[event] ??
      []
    return groups.flatMap((group: Json) =>
      group.hooks.map((each: Json) => each.command)
    )
  }

  test.each([
    [
      "settings.json",
      {
        ".factory/settings.json": JSON.stringify({
          model: "x",
          hooks: {
            ...guard,
            SessionStart: [hook("mine start")],
            Stop: [hook("mine stop")],
          },
        }),
      },
    ],
    [
      "the older hooks/hooks.json",
      {
        ".factory/hooks/hooks.json": JSON.stringify({
          ...guard,
          SessionStart: [hook("mine start")],
          Stop: [hook("mine stop")],
        }),
      },
    ],
    [
      "both files",
      {
        ".factory/hooks.json": JSON.stringify({
          ...guard,
          Stop: [hook("mine stop")],
        }),
        ".factory/settings.json": JSON.stringify({
          hooks: { SessionStart: [hook("mine start")] },
        }),
      },
    ],
  ])("in %s keep running next to ours", async (_, files) => {
    const bag = new FakeServer()
    await bag.edit({ "hooks/done.json": STOP })
    const a = await Machine.make(bag, [".factory"])
    for (const [path, text] of Object.entries(files)) await a.write(path, text)
    const before = await a.snapshot()
    await a.ok("setup", "--yes")

    expect(await running(a, "PreToolUse")).toEqual(["guard"])
    expect(await running(a, "SessionStart")).toEqual([
      "mine start",
      expect.stringContaining("session-start"),
    ])
    expect(await running(a, "SessionEnd")).toEqual([
      expect.stringContaining("session-push"),
    ])
    expect(await running(a, "Stop")).toEqual(["mine stop", "echo bag"])
    expect(await a.ok("doctor")).not.toMatch(/has no sync hook/)

    await bag.edit({ "hooks/done.json": null })
    await a.ok("sync")
    expect(await running(a, "Stop")).toEqual(["mine stop"])
    await a.ok("uninstall")
    expect(await a.snapshot()).toEqual(before)
  })

  test("ours never hides the user's for the end of a session", async () => {
    const a = await Machine.make(new FakeServer(), [".factory"])
    await a.write(
      ".factory/hooks.json",
      JSON.stringify({ SessionStart: [hook("mine start")] })
    )
    await a.write(
      ".factory/settings.json",
      JSON.stringify({ hooks: { SessionEnd: [hook("mine end")] } })
    )
    const before = await a.snapshot()
    await a.ok("setup", "--yes")
    expect(await running(a, "SessionEnd")).toEqual(["mine end"])
    expect(await a.ok("doctor")).not.toMatch(/has no sync hook/)
    await a.ok("uninstall")
    expect(await a.snapshot()).toEqual(before)
  })

  test("ours never makes the file that would replace later ones", async () => {
    const a = await Machine.make(new FakeServer(), [".factory"])
    await a.ok("setup", "--yes")
    expect(await a.read(".factory/hooks.json")).toBeNull()
    expect(await running(a, "SessionStart")).toHaveLength(1)
    await a.ok("uninstall")
    expect(await a.snapshot()).toEqual({
      "tool.js": expect.any(String),
    })
  })

  test("one that Droid does not run does not reach the bag", async () => {
    const bag = new FakeServer()
    const a = await Machine.make(bag, [".factory"])
    await a.write(".factory/hooks.json", '{"Stop":[]}')
    await a.write(
      ".factory/settings.json",
      JSON.stringify({ hooks: { Stop: [hook("replaced")] } })
    )
    expect(await a.ok("setup", "--yes")).toContain("does not run")
    expect(hooksIn(bag)).toEqual([])
  })

  test("a condition that the bag cannot hold keeps the hook here", async () => {
    const bag = new FakeServer()
    const a = await Machine.make(bag, [".factory"])
    const group = { matcher: "Execute", commandRegex: "^git ", ...hook("x") }
    await a.write(
      ".factory/hooks.json",
      JSON.stringify({ PreToolUse: [group] })
    )
    expect(await a.ok("setup", "--yes")).toContain("commandRegex")
    expect(hooksIn(bag)).toEqual([])
  })
})

describe("OpenCode's servers", () => {
  const PATH = ".config/opencode/opencode.json"
  const entry = { type: "local", command: ["run-a"] }

  test("are written in the form that every version reads", async () => {
    const bag = new FakeServer()
    await bag.edit({ "mcp/a.json": server("a") })
    const a = await Machine.make(bag, [])
    await a.write(".config/opencode/mine.txt", "")
    await a.ok("setup", "--yes")
    expect(await jsonc(a, PATH)).toEqual({ mcp: { a: entry } })
  })

  test("go where the user has theirs", async () => {
    const bag = new FakeServer()
    await bag.edit({ "mcp/a.json": server("a") })
    const a = await Machine.make(bag, [])
    const own = { type: "remote", url: "https://own.test/mcp" }
    await a.write(PATH, JSON.stringify({ mcp: { servers: { own } } }))
    await a.ok("setup", "--yes")
    expect(await jsonc(a, PATH)).toEqual({
      mcp: { servers: { own, a: entry } },
    })
    expect(JSON.parse(bag.text("mcp/own.json") ?? "")).toMatchObject({
      transport: "http",
      url: own.url,
    })
  })
})

describe("instructions that an agent reads only without ours", () => {
  test.each([
    ["opencode", ".config/opencode", ".claude/CLAUDE.md"],
    ["amp", ".config/amp", ".config/amp/CLAUDE.md"],
    ["amp", ".config/amp", ".config/amp/AGENT.md"],
  ])("%s goes on reading them", async (_, folder, theirs) => {
    const bag = new FakeServer()
    await bag.edit({ "instructions/shared.md": "Be brief.\n" })
    const a = await Machine.make(bag, [])
    await a.write(`${folder}/mine.txt`, "")
    await a.write(theirs, "My rules.\n")
    const said = await a.ok("setup", "--yes")
    expect(await a.read(`${folder}/AGENTS.md`)).toBeNull()
    expect(said).toMatch(/AGENTS\.md: is not made, because/)
    expect(await a.read(theirs)).toContain("My rules.")
    await a.ok("sync")
    expect(await a.read(`${folder}/AGENTS.md`)).toBeNull()
  })

  test("a file with nothing but the bag's is no reason to wait", async () => {
    const bag = new FakeServer()
    await bag.edit({ "instructions/shared.md": "Be brief.\n" })
    const a = await Machine.make(bag, [".claude"])
    await a.write(".config/opencode/mine.txt", "")
    await a.ok("setup", "--yes")
    expect(await a.read(".claude/CLAUDE.md")).toContain("Be brief.")
    expect(await a.read(".config/opencode/AGENTS.md")).toContain("Be brief.")
  })

  test("a file that is there already is used", async () => {
    const bag = new FakeServer()
    await bag.edit({ "instructions/shared.md": "Be brief.\n" })
    const a = await Machine.make(bag, [])
    await a.write(".claude/CLAUDE.md", "My rules.\n")
    await a.write(".config/opencode/AGENTS.md", "For OpenCode.\n")
    await a.ok("setup", "--yes")
    const text = await a.read(".config/opencode/AGENTS.md")
    expect(text).toContain("Be brief.")
    expect(text).toContain("For OpenCode.")
  })
})

test("every agent says how far its proof went", () => {
  expect(AGENT_NAMES.cursor).toBe("Cursor (Grok Build desktop)")
  const unproven = AGENTS.filter((agent) => AGENT_INFO[agent].proof === "docs")
  expect(unproven).toEqual(["cursor", "kiro", "zed", "junie"])
  expect(PROVEN_AGENTS).toEqual(
    AGENTS.filter((agent) => !unproven.includes(agent))
  )
})

describe("comments in settings", () => {
  test("one that was added after setup is there after uninstall", async () => {
    const bag = new FakeServer()
    await bag.edit({ "mcp/a.json": server("a") })
    const a = await Machine.make(bag, [])
    const path = `${ZED}/settings.json`
    await a.write(path, '{\n  // one\n  "vim_mode": true\n}\n')
    await a.ok("setup", "--yes")
    const text = (await a.read(path)) ?? ""
    await a.write(path, text.replace("// one", "// one\n  // two"))
    await a.ok("uninstall")
    const left = await a.read(path)
    expect(left).toContain("// one\n  // two\n")
    expect(left).not.toContain("run-a")
    expect(parseJson(left ?? "")).toMatchObject({ vim_mode: true })
  })

  test("also in TOML, and in a file that setup made", async () => {
    const bag = new FakeServer()
    await bag.edit({ "mcp/a.json": server("a") })
    const a = await Machine.make(bag, [])
    await a.write(".grok/config.toml", '[ui]\ntheme = "da#rk"\n')
    await a.write(`${ZED}/mine.txt`, "")
    await a.ok("setup", "--yes")
    const toml = (await a.read(".grok/config.toml")) ?? ""
    await a.write(".grok/config.toml", `# later\n${toml}`)
    const json = (await a.read(`${ZED}/settings.json`)) ?? ""
    await a.write(`${ZED}/settings.json`, `// later\n${json}`)
    await a.ok("uninstall")
    expect(await a.read(".grok/config.toml")).toMatch(/^# later\n\[ui\]/)
    expect(await a.read(".grok/config.toml")).not.toContain("run-a")
    expect(await a.read(`${ZED}/settings.json`)).toMatch(/^\/\/ later\n/)
    expect(await a.read(`${ZED}/settings.json`)).not.toContain("run-a")
  })

  test.each([
    [
      "between two",
      '{\n  "a": 1, // on a\n  // above b\n  "b": 2,\n  "c": 3\n}\n',
      '{\n  "a": 1, // on a\n  // above b\n  "c": 3\n}\n',
    ],
    [
      "before the last",
      '{\n  "a": 1, // on a\n  // above b\n  "b": 2\n}\n',
      '{\n  "a": 1 // on a\n  // above b\n}\n',
    ],
    [
      "after the first",
      '{\n  "b": 2, // on b\n  // above c\n  "c": 3\n}\n',
      '{\n  // on b\n  // above c\n  "c": 3\n}\n',
    ],
    [
      "with a last comma",
      '{\n  "a": 1, /* a */\n  "b": 2, // on b\n}\n',
      '{\n  "a": 1, /* a */\n  // on b\n}\n',
    ],
    [
      "around the only one",
      '{\n  // above\n  "b": 2 // on b\n  // below\n}\n',
      "{\n  // above\n  // on b\n  // below\n}\n",
    ],
    ["on one line", '{ "a": 1, /* b */ "b": 2 }', '{ "a": 1 /* b */ }'],
    ["and none at all", '{\n  "b": 2,\n}\n', "{}\n"],
    ["with a comma in it", '{ "b": 2 /* , */, "c": 3 }', '{ /* , */ "c": 3 }'],
  ])("stay when a member goes: %s", (_, before, after) => {
    const left = editJson(before, ["b"], undefined)
    expect(left).toBe(after)
    const { b, ...rest } = parseJson(before) as Json
    expect(b).toBe(2)
    expect(parseJson(left)).toEqual(rest)
  })

  test("stay with their member when another comes and goes", () => {
    for (const text of [
      '{\n  "a": 1 // on a\n}\n',
      '{\n  "a": 1, // on a\n  // end\n}\n',
      '{ "a": 1 /* a */ }',
      '{\r\n  "a": 1 // on a\r\n}\r\n',
    ]) {
      const more = editJson(text, ["b"], 2)
      expect(parseJson(more)).toEqual({ a: 1, b: 2 })
      if (text.includes("\n")) expect(more).toMatch(/"a": 1, \/\/ on a\r?\n/)
      expect(editJson(more, ["b"], undefined)).toBe(text)
    }
  })

  test("stay when a value is replaced", () => {
    const text = '{\n  // above\n  "b": { "x": 1 }, // on b\n  "c": 3 // c\n}\n'
    expect(editJson(text, ["b"], 2)).toBe(
      '{\n  // above\n  "b": 2, // on b\n  "c": 3 // c\n}\n'
    )
  })
})

describe("a remote server without a type", () => {
  const url = "https://own.test/mcp"
  test.each([
    ["cline", ".cline/data/settings/cline_mcp_settings.json", "url", "sse"],
    ["antigravity", ".gemini/config/mcp_config.json", "url", "http"],
    ["antigravity", ".gemini/config/mcp_config.json", "serverUrl", "http"],
    ["gemini", ".gemini/settings.json", "url", "sse"],
    ["gemini", ".gemini/settings.json", "httpUrl", "http"],
    ["qwen", ".qwen/settings.json", "url", "sse"],
    ["qwen", ".qwen/settings.json", "httpUrl", "http"],
    ["devin", `${DEVIN}/mcp_config.json`, "url", "http"],
    ["kiro", ".kiro/settings/mcp.json", "url", "http"],
    ["cursor", ".cursor/mcp.json", "url", "http"],
    ["junie", ".junie/mcp/mcp.json", "url", "http"],
  ])("%s, %s: %s is %s", async (_, path, key, transport) => {
    const bag = new FakeServer()
    const a = await Machine.make(bag, [])
    await a.write(path, JSON.stringify({ mcpServers: { own: { [key]: url } } }))
    await a.ok("setup", "--yes")
    expect(JSON.parse(bag.text("mcp/own.json") ?? "null")).toMatchObject({
      transport,
      url,
    })
  })
})

describe("a server that the user switched off", () => {
  const off = { command: "off", disabled: true }
  const cases: [string, string, string][] = [
    [
      "cline",
      ".cline/data/settings/cline_mcp_settings.json",
      JSON.stringify({ mcpServers: { off } }),
    ],
    ["claude", ".claude.json", JSON.stringify({ mcpServers: { off } })],
    [
      "opencode",
      ".config/opencode/opencode.json",
      '{"mcp":{"off":{"type":"local","command":["off"],"enabled":false}}}',
    ],
    [
      "codex",
      ".codex/config.toml",
      '[mcp_servers.off]\ncommand = "off"\nenabled = false\n',
    ],
    [
      "qwen",
      ".qwen/settings.json",
      '{"mcpServers":{"off":{"command":"off"}},"mcp":{"excluded":["o*"]}}',
    ],
    [
      "gemini",
      ".gemini/settings.json",
      '{"mcpServers":{"off":{"command":"off"}},"mcp":{"allowed":["on"]}}',
    ],
  ]
  test.each(cases)("in %s stays there", async (_, path, text) => {
    const bag = new FakeServer()
    const a = await Machine.make(bag, [".claude", ".copilot"])
    await a.write(path, text)
    const said = await a.ok("setup", "--yes")
    expect(said).toMatch(/MCP server off .*switched off/)
    expect(bag.text("mcp/off.json")).toBeUndefined()
    expect((await a.read(".copilot/mcp-config.json")) ?? "").not.toContain(
      '"off"'
    )
    expect(await a.read(path)).toContain("off")
  })

  test("one of the bag is not taken out of it, nor switched on", async () => {
    const bag = new FakeServer()
    await bag.edit({ "mcp/a.json": server("a") })
    const a = await Machine.make(bag, [".cursor", ".copilot"])
    await a.ok("setup", "--yes")
    const settings = await jsonc(a, ".cursor/mcp.json")
    settings.mcpServers.a.disabled = true
    await a.write(".cursor/mcp.json", JSON.stringify(settings))
    await a.ok("sync")
    expect(bag.text("mcp/a.json")).toBeDefined()
    await bag.edit({ "mcp/a.json": server("a").replace("run-a", "newer") })
    await a.ok("sync")
    const { a: here } = (await jsonc(a, ".cursor/mcp.json")).mcpServers
    expect(here).toMatchObject({ command: "run-a", disabled: true })
    expect(await a.read(".copilot/mcp-config.json")).toContain("newer")
  })
})

describe("hooks of the bag", () => {
  const CHECK = JSON.stringify({
    name: "check",
    event: "pre-tool-use",
    matcher: "Bash",
    command: "echo check",
    timeoutSec: 7,
  })
  const handler = { type: "command", command: "echo check", timeout: 7 }
  /** By each maker's docs, with the name that it has for a shell command. */
  test.each([
    ["grok", ".grok/hooks/agentbag.json", ".grok", "Bash"],
    ["devin", `${DEVIN}/config.json`, DEVIN, "exec"],
    ["qwen", ".qwen/settings.json", ".qwen", "Bash"],
    ["junie", ".junie/config.json", ".junie", "Bash"],
  ])("are what %s reads", async (_, path, folder, matcher) => {
    const bag = new FakeServer()
    await bag.edit({ "hooks/check.json": CHECK })
    const a = await Machine.make(bag, [])
    await a.write(`${folder}/mine.txt`, "")
    const before = await a.snapshot()
    await a.ok("setup", "--yes")
    expect(await jsonc(a, path)).toEqual({
      hooks: {
        PreToolUse: [{ matcher, hooks: [handler] }],
        SessionStart: [
          {
            hooks: [
              {
                type: "command",
                command: expect.stringContaining("session-start"),
                timeout: 10,
              },
            ],
          },
        ],
        SessionEnd: [
          {
            hooks: [
              {
                type: "command",
                command: expect.stringContaining("session-push"),
                timeout: 3,
              },
            ],
          },
        ],
      },
    })
    await a.ok("uninstall")
    expect(await a.snapshot()).toEqual(before)
  })
})

test.each([
  ["cursor", ".cursor/mcp.json", "url"],
  ["droid", ".factory/mcp.json", "url"],
  ["qwen", ".qwen/settings.json", "httpUrl"],
  ["junie", ".junie/mcp/mcp.json", "url"],
])("%s keeps the secret of a header to itself", async (_, path, key) => {
  const bag = new FakeServer()
  const a = await Machine.make(bag, [".claude"])
  const secret = fake(40)
  const own = {
    type: "http",
    [key]: "https://own.test/mcp",
    headers: { Authorization: `Bearer ${secret}`, "X-Team": "blue" },
  }
  await a.write(path, JSON.stringify({ mcpServers: { own } }))
  expect(await a.ok("setup", "--yes")).not.toContain(secret)
  for (const bytes of bag.blobs.values())
    expect(Buffer.from(bytes).toString()).not.toContain(secret)
  expect(JSON.parse(bag.text("mcp/own.json") ?? "null").headers).toEqual({
    Authorization: expect.stringMatching(/^Bearer \$\{\w+\}$/),
    "X-Team": "blue",
  })
  expect(await a.read(path)).toContain(secret)
  expect(await a.read(".claude.json")).not.toContain(secret)
})
