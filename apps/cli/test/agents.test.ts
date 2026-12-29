import { describe, expect, test } from "vitest"
import { fake } from "../../../packages/contract/test/fake.ts"
import { FakeServer } from "./fake-server.ts"
import { Machine, skill } from "./machine.ts"

const CLAUDE_MCP = ".claude.json"
const CODEX_MCP = ".codex/config.toml"
const COPILOT_MCP = ".copilot/mcp-config.json"
const CLAUDE_HOOKS = ".claude/settings.json"
const $ = (name: string) => `\${${name}}`

/** The path of the only file of a kind in the bag. */
const only = (server: FakeServer, root: string) => {
  const paths = Object.keys(server.head().manifest).filter((path) =>
    path.startsWith(`${root}/`)
  )
  expect(paths).toHaveLength(1)
  return paths[0] ?? ""
}

const FULL: Record<string, string> = {
  ".claude/skills/review/SKILL.md": skill("one"),
  ".claude/skills/review/refs/a.md": "a",
  ".claude/CLAUDE.md": "Be brief.\n",
  [CLAUDE_MCP]: JSON.stringify(
    {
      numStartups: 4,
      mcpServers: { docs: { type: "http", url: "https://docs.test/mcp" } },
    },
    null,
    2
  ),
  [CLAUDE_HOOKS]: `{
    "model": "opus",
    "hooks": {
        "PreToolUse": [
            { "matcher": "Bash", "hooks": [{ "type": "command", "command": "echo hi", "timeout": 5 }] }
        ]
    }
}
`,
  ".codex/AGENTS.md": "Codex text.\n",
  [CODEX_MCP]: `# mine
model = "gpt-5"   # keep

[mcp_servers.files]
command = "npx"
args = ["-y", "files"]
`,
  ".copilot/copilot-instructions.md": "Copilot text.\n",
}

describe("capture and apply", () => {
  test("a second machine gets everything, and a second apply changes nothing", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, FULL)
    const b = await Machine.setUp(server)
    expect(await b.read(".claude/skills/review/refs/a.md")).toBe("a")
    expect(await b.read(".claude/CLAUDE.md")).toContain("Be brief.")
    expect(await b.read(".claude/CLAUDE.md")).not.toContain("Codex text.")
    expect(await b.read(".codex/AGENTS.md")).toContain("Codex text.")
    expect(await b.read(".copilot/copilot-instructions.md")).toContain(
      "Copilot text."
    )
    expect((await b.json(CLAUDE_MCP)).mcpServers).toMatchObject({
      docs: { type: "http", url: "https://docs.test/mcp" },
      files: { command: "npx", args: ["-y", "files"] },
    })
    expect(await b.read(CODEX_MCP)).toContain("[mcp_servers.docs]")
    expect(Object.keys((await b.json(COPILOT_MCP)).mcpServers).sort()).toEqual([
      "docs",
      "files",
    ])
    expect(JSON.stringify(await b.json(CLAUDE_HOOKS))).toContain("echo hi")

    for (const machine of [a, b]) {
      const { seq } = server.head()
      const before = await machine.snapshot()
      await machine.ok("sync")
      await machine.remove(".agentbag/last-sync.json")
      await machine.ok("sync")
      expect(await machine.snapshot()).toEqual(before)
      expect(server.head().seq).toBe(seq)
    }
  })

  test("everything around our own entries keeps its bytes", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, FULL)
    const toml = (await a.read(CODEX_MCP)) ?? ""
    expect(toml.startsWith(FULL[CODEX_MCP] ?? "?")).toBe(true)
    const settings = (await a.read(CLAUDE_HOOKS)) ?? ""
    expect(settings).toContain('    "model": "opus",\n')
    expect(settings).toContain(
      '            { "matcher": "Bash", "hooks": [{ "type": "command", "command": "echo hi", "timeout": 5 }] }'
    )
    expect((await a.json(CLAUDE_MCP)).numStartups).toBe(4)
  })

  test("`uninstall` restores the home folder exactly", async () => {
    const server = new FakeServer()
    await server.edit({
      "skills/other/SKILL.md": skill("x", "other"),
      "mcp/extra.json":
        '{"name":"extra","transport":"stdio","command":"extra"}',
    })
    const a = await Machine.make(server)
    for (const [path, text] of Object.entries(FULL)) await a.write(path, text)
    const before = await a.snapshot()
    await a.ok("setup", "--yes")
    expect(await a.snapshot()).not.toEqual(before)
    await a.ok("uninstall")
    expect(await a.snapshot()).toEqual(before)
    expect(await a.read(".agentbag/config.json")).toBeNull()
  })
})

describe("instructions", () => {
  test("existing text moves into the block, with a backup", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, {
      ".claude/CLAUDE.md": "Be brief.\n",
    })
    expect(server.text("instructions/claude.md")).toContain("Be brief.")
    const text = (await a.read(".claude/CLAUDE.md")) ?? ""
    expect(text.match(/Be brief\./g)).toHaveLength(1)
    expect(text).not.toBe("Be brief.\n")
    const backups = Object.entries(await a.snapshot(a.path(".agentbag/backup")))
    expect(
      backups.some(
        ([, data]) => Buffer.from(data, "base64").toString() === "Be brief.\n"
      )
    ).toBe(true)
  })

  test("the block is replaced, not repeated, and text outside it is untouched", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, {
      ".claude/CLAUDE.md": "Be brief.\n",
    })
    const block = (await a.read(".claude/CLAUDE.md")) ?? ""
    await a.write(".claude/CLAUDE.md", `Above.\n\n${block}\nBelow.\n`)
    await server.edit({ "instructions/claude.md": "Be exact.\n" })
    await a.ok("sync")
    const text = (await a.read(".claude/CLAUDE.md")) ?? ""
    expect(text.startsWith("Above.\n\n")).toBe(true)
    expect(text.endsWith("\nBelow.\n")).toBe(true)
    expect(text.match(/Be exact\./g)).toHaveLength(1)
    expect(text).not.toContain("Be brief.")
    expect(server.text("instructions/claude.md")).toBe("Be exact.\n")
  })

  test("an edit inside the block is sent", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, {
      ".claude/CLAUDE.md": "Be brief.\n",
    })
    const text = (await a.read(".claude/CLAUDE.md")) ?? ""
    await a.write(".claude/CLAUDE.md", text.replace("Be brief.", "Be kind."))
    await a.ok("sync")
    expect(server.text("instructions/claude.md")).toContain("Be kind.")
  })
})

describe("MCP servers", () => {
  test("one applied to Codex and captured back gives no change", async () => {
    const server = new FakeServer()
    await server.edit({
      "mcp/docs.json": JSON.stringify({
        name: "docs",
        transport: "http",
        url: "https://docs.test/mcp",
        headers: { Authorization: `Bearer ${$("DOCS_TOKEN")}` },
      }),
      "mcp/files.json": JSON.stringify({
        name: "files",
        transport: "stdio",
        command: "npx",
        env: { FILES_KEY: $("FILES_KEY") },
      }),
    })
    const { seq } = server.head()
    const a = await Machine.setUp(server)
    const toml = await a.read(CODEX_MCP)
    expect(toml).toContain("[mcp_servers.docs]")
    expect(toml).toContain("DOCS_TOKEN")
    expect(toml).not.toContain("$" + "{")
    await a.ok("sync")
    expect(server.head().seq).toBe(seq)
    expect(await a.read(CODEX_MCP)).toBe(toml)
  })

  test("a secret stays on the machine, also when the bag changes the server", async () => {
    const server = new FakeServer()
    const secret = fake(40)
    const a = await Machine.setUp(server, {
      [CLAUDE_MCP]: JSON.stringify({
        mcpServers: {
          gh: { type: "stdio", command: "gh-mcp", env: { GH_KEY: secret } },
        },
      }),
    })
    const path = only(server, "mcp")
    expect(server.text(path)).toContain($("GH_GH_KEY"))
    for (const bytes of server.blobs.values())
      expect(Buffer.from(bytes).toString()).not.toContain(secret)
    // Both setup, whose output this is, and `status` say what was held back.
    for (const text of [a.output.join("\n"), await a.ok("status")]) {
      expect(text).toMatch(/Not sent:\n {2}MCP server gh .*GH_GH_KEY$/m)
      expect(text).not.toContain(secret)
    }

    const def = JSON.parse(server.text(path) ?? "")
    await server.edit({ [path]: JSON.stringify({ ...def, args: ["--new"] }) })
    await a.ok("sync")
    expect((await a.json(CLAUDE_MCP)).mcpServers.gh).toMatchObject({
      args: ["--new"],
      env: { GH_KEY: secret },
    })
    const { seq } = server.head()
    await a.ok("sync")
    expect(server.head().seq).toBe(seq)
  })

  test("one removed in an agent is removed everywhere", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, FULL)
    const b = await Machine.setUp(server)
    const settings = await a.json(CLAUDE_MCP)
    delete settings.mcpServers.files
    await a.write(CLAUDE_MCP, JSON.stringify(settings))
    await a.ok("sync")
    await b.ok("sync")
    for (const machine of [a, b])
      expect(await machine.read(CODEX_MCP)).not.toContain("mcp_servers.files")
    expect(await a.read(CODEX_MCP)).toContain('model = "gpt-5"   # keep')
  })

  test("a settings file that cannot be read is left alone and deletes nothing", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, FULL)
    const { seq } = server.head()
    await a.write(CLAUDE_MCP, "{ not json")
    await a.write(CODEX_MCP, "= not toml")
    await a.ok("sync")
    expect(server.head().seq).toBe(seq)
    expect(await a.read(CLAUDE_MCP)).toBe("{ not json")
    expect(await a.read(CODEX_MCP)).toBe("= not toml")
  })

  test.each([
    ["claude", CLAUDE_MCP],
    ["codex", CODEX_MCP],
    ["copilot", COPILOT_MCP],
  ])(
    "one deleted while the settings of %s cannot be read goes later",
    async (agent, file) => {
      const path = "mcp/docs.json"
      const server = new FakeServer()
      await server.edit({
        [path]: JSON.stringify({
          name: "docs",
          transport: "http",
          url: "https://docs.test/mcp",
        }),
      })
      const a = await Machine.setUp(server, {}, [`.${agent}`])
      const good = (await a.read(file)) ?? ""
      expect(good).toContain("docs.test")
      const inLedger = async () => {
        const { sources } = await a.json(".agentbag/ledger.json")
        return Object.keys(sources).filter(
          (id) => id.startsWith("mcp:") && sources[id].items[path]
        )
      }
      const before = await inLedger()
      expect(before).toHaveLength(1)

      await a.write(file, `${good}\n= {`)
      await server.edit({ [path]: null })
      const { seq } = server.head()
      for (let i = 0; i < 2; i++) {
        await a.ok("sync")
        expect(await inLedger()).toEqual(before)
      }
      expect(await a.read(file)).toBe(`${good}\n= {`)

      await a.write(file, good)
      await a.ok("sync")
      expect((await a.read(file)) ?? "").not.toContain("docs.test")
      expect(await inLedger()).toEqual([])
      await a.ok("sync")
      expect(server.head().seq).toBe(seq)
      expect(server.text(path)).toBeUndefined()
    }
  )
})

describe("hooks", () => {
  test("our own hook is installed once and never sent", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, FULL)
    await a.ok("setup", "--yes")
    for (const path of [
      CLAUDE_HOOKS,
      ".codex/hooks.json",
      ".copilot/hooks/agentbag.json",
    ])
      expect((await a.read(path))?.match(/session-start/g)).toHaveLength(1)
    expect(only(server, "hooks")).toMatch(/^hooks\//)
    for (const bytes of server.blobs.values())
      expect(Buffer.from(bytes).toString()).not.toContain("session-start")
  })

  test("a hook edited on one machine is replaced on the other", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, FULL)
    const b = await Machine.setUp(server)
    const text = (await a.read(CLAUDE_HOOKS)) ?? ""
    await a.write(CLAUDE_HOOKS, text.replace("echo hi", "echo bye"))
    await a.ok("sync")
    await b.ok("sync")
    const other = (await b.read(CLAUDE_HOOKS)) ?? ""
    expect(other).toContain("echo bye")
    expect(other).not.toContain("echo hi")
  })
})
