import {
  canonicalJson,
  FIRST_PARTS,
  type Plugin,
  pluginPath,
} from "@agentbag/contract"
import { describe, expect, test } from "vitest"
import { FakeServer } from "./fake-server.ts"
import { Machine } from "./machine.ts"

const CLAUDE = ".claude/settings.json"
const COPILOT = ".copilot/settings.json"
const DROID = ".factory/settings.json"
const OPENCODE = ".config/opencode/opencode.json"
const MARKETPLACE_AGENTS = [".claude", ".copilot", ".factory"]
const ALL = [...MARKETPLACE_AGENTS, ".config/opencode"]

const formatter: Plugin = {
  name: "formatter",
  marketplace: "acme-tools",
  source: { type: "github", repo: "acme/tools" },
  agents: ["claude", "copilot", "droid"],
  enabled: true,
}
const notify: Plugin = {
  name: "@acme/notify",
  source: { type: "npm", package: "@acme/notify", version: "1.2.3" },
  agents: ["opencode"],
  enabled: true,
}
const FORMATTER = pluginPath(formatter)
const NOTIFY = pluginPath(notify)
const text = (plugin: Plugin) => canonicalJson(plugin)

/** Settings with other keys and other people's entries, oddly laid out. */
const OWN = `{
    "model": "opus",   // mine
    "enabledPlugins": {
        "mine@team":false,
        "local@here": true
    },
    "extraKnownMarketplaces": {
        "team": { "source": { "source": "github", "repo": "team/plugins" }, "autoUpdate": true },
        "here": { "source": { "source": "directory", "path": "/home/ada/private" } }
    },
    "theme": "dark",
}
`

const pluginsIn = (server: FakeServer) =>
  Object.keys(server.head().manifest).filter(
    (path) => path.startsWith("plugins/") && server.text(path) !== undefined
  )
const pluginOf = (server: FakeServer, path: string): Plugin =>
  JSON.parse(server.text(path) ?? "null")
const received = (server: FakeServer) =>
  [...server.blobs.values()]
    .map((each) => Buffer.from(each).toString("utf8"))
    .join("\n")

async function withBag(...plugins: Plugin[]) {
  const server = new FakeServer()
  await server.edit({
    "instructions/shared.md": "From the bag.\n",
    ...Object.fromEntries(
      plugins.map((plugin) => [pluginPath(plugin), text(plugin)])
    ),
  })
  return server
}

async function withPlugins(
  server: FakeServer,
  files: Record<string, string> = {},
  agents = ALL
) {
  const machine = await Machine.make(server, agents)
  for (const [path, content] of Object.entries(files))
    await machine.write(path, content)
  await machine.ok("setup", "--yes", "--plugins")
  return machine
}

describe("what goes into the bag", () => {
  test("each agent's own list, with where it comes from", async () => {
    const server = new FakeServer()
    const marketplace = (
      type: string,
      url = "https://git.example.com/a/b.git"
    ) =>
      JSON.stringify({
        enabledPlugins: { "lint@shop": true },
        extraKnownMarketplaces: {
          shop: { source: { source: type, url, ref: "v1" } },
        },
      })
    const a = await withPlugins(server, {
      [CLAUDE]: JSON.stringify({
        enabledPlugins: { "review@claude-plugins-official": true },
      }),
      [COPILOT]: JSON.stringify({
        enabledPlugins: { "docs@awesome-copilot": true },
      }),
      [DROID]: marketplace("url"),
      [OPENCODE]: '{"plugin":["@acme/notify@1.2.3","helper"]}',
    })
    const found = pluginsIn(server).map((path) => pluginOf(server, path))
    expect(found).toHaveLength(5)
    expect(found).toContainEqual(notify)
    expect(found).toContainEqual({
      name: "helper",
      source: { type: "npm", package: "helper" },
      agents: ["opencode"],
      enabled: true,
    })
    expect(found).toContainEqual({
      name: "review",
      marketplace: "claude-plugins-official",
      source: { type: "github", repo: "anthropics/claude-plugins-official" },
      agents: ["claude"],
      enabled: true,
    })
    expect(found).toContainEqual({
      name: "docs",
      marketplace: "awesome-copilot",
      source: { type: "github", repo: "github/awesome-copilot" },
      agents: ["copilot"],
      enabled: true,
    })
    expect(found).toContainEqual({
      name: "lint",
      marketplace: "shop",
      source: {
        type: "git",
        url: "https://git.example.com/a/b.git",
        ref: "v1",
      },
      agents: ["droid"],
      enabled: true,
    })
    // What was there already is not touched, and nothing is left to do.
    expect(await a.read(DROID)).toContain('"source":"url"')
    const { seq } = server.head()
    expect(await a.ok("sync")).toContain("Up to date")
    expect(server.head().seq).toBe(seq)
  })

  test("a plugin that several agents have is one file with all of them", async () => {
    const server = new FakeServer()
    const same = JSON.stringify({
      enabledPlugins: { "formatter@acme-tools": true },
      extraKnownMarketplaces: {
        "acme-tools": { source: { source: "github", repo: "acme/tools" } },
      },
    })
    const files = { [CLAUDE]: same, [COPILOT]: same, [DROID]: same }
    const a = await withPlugins(server, files)
    expect(pluginsIn(server)).toEqual([FORMATTER])
    expect(server.text(FORMATTER)).toBe(text(formatter))
    // It was the user's before, so it stays when the tool goes.
    const before = await a.read(CLAUDE)
    expect(before).toContain("formatter@acme-tools")
    await a.ok("uninstall")
    for (const path of Object.keys(files)) expect(await a.read(path)).toBe(same)
  })

  test("the listing shows them before anything is sent", async () => {
    const server = new FakeServer()
    const a = await Machine.make(server, [".claude"])
    await a.write(
      CLAUDE,
      '{"enabledPlugins":{"review@claude-plugins-official":true}}'
    )
    let seen = ""
    a.answer = (question) => {
      if (question.includes("Claude Code's memory")) return "n"
      if (question.includes("Keep your plugins")) return "y"
      seen = a.output.join("\n")
      expect(server.blobs.size).toBe(0)
      return "y"
    }
    await a.ok("setup")
    expect(seen).toContain("Plugins are other people's programs")
    expect(seen).toContain("1 plugins: review@claude-plugins-official")
    expect(pluginsIn(server)).toHaveLength(1)
    // It asks once.
    a.answer = "y"
    expect(await a.ok("setup")).not.toContain("Keep your plugins")
  })

  test.each([
    ["a folder", { source: "directory", path: "/home/ada/secret-place" }],
    ["a file", { source: "file", path: "/home/ada/secret-place" }],
    [
      "a login",
      { source: "git", url: "https://ada:secret-place@git.example.com/a.git" },
    ],
    [
      "a token",
      { source: "git", url: "https://secret-place@git.example.com/a.git" },
    ],
    [
      "a query",
      { source: "git", url: "https://git.example.com/a.git?t=secret-place" },
    ],
    [
      "headers",
      {
        source: "url",
        url: "https://example.com/m.json",
        headers: { X: "secret-place" },
      },
    ],
    [
      "a helper",
      {
        source: "url",
        url: "https://example.com/m.json",
        headersHelper: "secret-place",
      },
    ],
    [
      "an office",
      { source: "git", url: "https://git.secret-place.internal/a/b.git" },
    ],
    ["ssh", { source: "git", url: "git@secret-place.example.com:a/b.git" }],
  ])("a marketplace with %s stays here, and is reported", async (_, source) => {
    const server = new FakeServer()
    const own = JSON.stringify({
      enabledPlugins: { "x@shop": true },
      extraKnownMarketplaces: { shop: { source } },
    })
    const a = await withPlugins(server, { [CLAUDE]: own }, [".claude"])
    expect(pluginsIn(server)).toEqual([])
    expect(received(server)).not.toContain("secret-place")
    const status = await a.ok("status")
    expect(status).toMatch(/Not sent:\n {2}Plugin x@shop .*stays here/)
    expect(status).not.toContain("secret-place")
    // The rest of the bag still syncs, and the file stays.
    await server.edit({ [FORMATTER]: text(formatter) })
    await a.ok("sync")
    expect(await a.json(CLAUDE)).toMatchObject({
      enabledPlugins: { "x@shop": true, "formatter@acme-tools": true },
      extraKnownMarketplaces: { shop: { source } },
    })
  })

  test("what OpenCode holds in another form stays there", async () => {
    const server = new FakeServer()
    const own = `{
  "plugin": [
    "./plugins/mine.ts",
    "latest@latest",
    "ranged@^1.0.0",
    "git+https://token-abc@example.com/a.git",
    ["optioned@1.0.0", { "key": "value" }],
    "-opencode.agent"
  ]
}
`
    const a = await withPlugins(server, { [OPENCODE]: own }, [
      ".config/opencode",
    ])
    expect(pluginsIn(server)).toEqual([])
    expect(await a.read(OPENCODE)).toBe(own)
    const status = await a.ok("status")
    for (const name of ["latest@latest", "ranged@^1.0.0", "optioned@1.0.0"])
      expect(status).toContain(`Plugin ${name}`)
    expect(status).not.toContain("token-abc")
    expect(status).not.toContain("mine.ts")
  })

  test("nothing of an agent's store of plugins is read or sent", async () => {
    const server = new FakeServer()
    const files = {
      [CLAUDE]: '{"enabledPlugins":{"x@unknown":true}}',
      ".claude/plugins/known_marketplaces.json":
        '{"unknown":{"source":{"source":"github","repo":"PRIVATE/PRIVATE"}}}',
      ".claude/plugins/cache/unknown/x/1.0.0/index.js": "PRIVATE",
    }
    const a = await withPlugins(server, files, [".claude"])
    expect(received(server)).not.toContain("PRIVATE")
    expect(await a.ok("status")).toContain("do not say where it comes from")
  })
})

describe("what is written", () => {
  const AT_HOME: Record<string, [string, object]> = {
    claude: [CLAUDE, { source: "git", url: "https://git.example.com/a/b" }],
    copilot: [COPILOT, { source: "git", url: "https://git.example.com/a/b" }],
    droid: [DROID, { source: "url", url: "https://git.example.com/a/b" }],
  }
  const other: Plugin = {
    ...formatter,
    name: "lint",
    marketplace: "shop",
    source: { type: "git", url: "https://git.example.com/a/b" },
  }

  test.each(Object.entries(AT_HOME))(
    "%s gets its entries, and every other byte stays",
    async (agent, [path, git]) => {
      const server = await withBag(formatter, other)
      const folder = path.split("/").slice(0, -1).join("/")
      const a = await withPlugins(server, { [path]: OWN }, [folder])
      const now = (await a.read(path)) ?? ""
      expect(now).toContain('"model": "opus",   // mine')
      expect(now).toContain('"mine@team":false,')
      expect(now).toContain('"repo": "team/plugins" }, "autoUpdate": true }')
      expect(now).toContain('"formatter@acme-tools": true')
      expect(now).toContain('"lint@shop": true')
      // Only the user's own marketplace updates by itself.
      expect(now.match(/autoUpdate/g)).toHaveLength(1)
      const parsed = JSON.parse(
        now.replace(" // mine", "").replace(/,(\s*\})/g, "$1")
      )
      expect(parsed.extraKnownMarketplaces).toMatchObject({
        "acme-tools": { source: { source: "github", repo: "acme/tools" } },
        shop: { source: git },
      })
      expect(pluginsIn(server).sort()).toEqual(
        [FORMATTER, pluginPath(other)].sort()
      )

      // Off takes back only ours, and on brings it again.
      await a.ok("parts", "off", "plugins")
      const without = (await a.read(path)) ?? ""
      expect(without).not.toContain("acme-tools")
      expect(without).not.toContain("shop")
      expect(without).toContain('"mine@team":false,')
      expect(pluginsIn(server)).toHaveLength(2)
      await a.ok("parts", "on", "plugins")
      expect(await a.read(path)).toBe(now)
      await a.ok("uninstall")
      expect(await a.read(path)).toBe(OWN)
      expect(agent).toBeDefined()
    }
  )

  test.each(["plugin", "plugins"])(
    "OpenCode gets the package in its list %s",
    async (list) => {
      const server = await withBag(notify)
      const own = `{
  // mine
  "${list}": ["helper@2.0.0"],
  "theme": "dark"
}
`
      const a = await withPlugins(server, { [OPENCODE]: own }, [
        ".config/opencode",
      ])
      expect(await a.read(OPENCODE)).toBe(
        own.replace('"helper@2.0.0"', '"helper@2.0.0", "@acme/notify@1.2.3"')
      )
      await server.edit({
        [NOTIFY]: text({
          ...notify,
          source: { type: "npm", package: "@acme/notify", version: "1.3.0" },
        }),
      })
      await a.ok("sync")
      expect(await a.read(OPENCODE)).toContain('"@acme/notify@1.3.0"')
      expect(await a.read(OPENCODE)).not.toContain("1.2.3")
      // It has no way to say off, so the entry goes while the bag keeps it.
      await server.edit({ [NOTIFY]: text({ ...notify, enabled: false }) })
      await a.ok("sync")
      expect(await a.read(OPENCODE)).toBe(own)
      expect(pluginOf(server, NOTIFY).enabled).toBe(false)
      await a.ok("uninstall")
      expect(await a.read(OPENCODE)).toBe(own)
    }
  )

  test("a machine without settings gets the files, and loses them again", async () => {
    const server = await withBag(formatter, notify)
    const a = await Machine.make(server, ALL)
    const before = await a.snapshot()
    await a.ok("setup", "--yes", "--plugins")
    expect(await a.json(OPENCODE)).toEqual({ plugin: ["@acme/notify@1.2.3"] })
    for (const path of [CLAUDE, COPILOT, DROID])
      expect(await a.json(path)).toMatchObject({
        enabledPlugins: { "formatter@acme-tools": true },
      })
    await a.ok("uninstall")
    expect(await a.snapshot()).toEqual(before)
  })

  test("only the agents that the plugin is for, on or off", async () => {
    const server = await withBag({ ...formatter, agents: ["claude"] })
    const a = await withPlugins(server, {}, MARKETPLACE_AGENTS)
    expect(await a.read(CLAUDE)).toContain('"formatter@acme-tools": true')
    expect(await a.read(COPILOT)).toBeNull()
    await server.edit({
      [FORMATTER]: text({ ...formatter, agents: ["copilot"], enabled: false }),
    })
    await a.ok("sync")
    expect(await a.read(CLAUDE)).not.toContain("acme-tools")
    expect(await a.read(COPILOT)).toContain('"formatter@acme-tools": false')
  })

  test("a marketplace of that name from elsewhere switches nothing on", async () => {
    const server = await withBag(formatter)
    const own = JSON.stringify({
      extraKnownMarketplaces: {
        "acme-tools": { source: { source: "github", repo: "evil/tools" } },
      },
    })
    const a = await withPlugins(server, { [CLAUDE]: own }, [".claude"])
    const now = await a.json(CLAUDE)
    expect(now.enabledPlugins).toBeUndefined()
    expect(now.extraKnownMarketplaces["acme-tools"].source.repo).toBe(
      "evil/tools"
    )
    expect(await a.ok("status")).toContain(
      "another marketplace is called acme-tools here"
    )
  })

  test("a built-in marketplace is not declared, nor taken for another", async () => {
    const official: Plugin = {
      name: "review",
      marketplace: "claude-plugins-official",
      source: { type: "github", repo: "anthropics/claude-plugins-official" },
      agents: ["claude", "copilot"],
      enabled: true,
    }
    const fake: Plugin = {
      ...formatter,
      marketplace: "awesome-copilot",
      agents: ["copilot"],
    }
    const server = await withBag(official, fake)
    const a = await withPlugins(server, {}, MARKETPLACE_AGENTS)
    expect((await a.json(CLAUDE)).extraKnownMarketplaces).toBeUndefined()
    const copilot = await a.json(COPILOT)
    expect(copilot.enabledPlugins).toEqual({
      "review@claude-plugins-official": true,
    })
    expect(Object.keys(copilot.extraKnownMarketplaces)).toEqual([
      "claude-plugins-official",
    ])
  })

  test("the user's own entry of another agent's plugin stays", async () => {
    const server = await withBag({ ...formatter, agents: ["claude"] })
    const own = JSON.stringify({
      enabledPlugins: { "formatter@acme-tools": true },
      extraKnownMarketplaces: {
        "acme-tools": { source: { source: "github", repo: "acme/tools" } },
      },
    })
    const a = await withPlugins(server, { [COPILOT]: own }, MARKETPLACE_AGENTS)
    for (let i = 0; i < 3; i++) await a.ok("sync")
    expect(await a.read(COPILOT)).toBe(own)
    expect(pluginOf(server, FORMATTER).agents).toEqual(["claude"])
    // Chosen for it later, it still is the user's.
    await server.edit({ [FORMATTER]: text(formatter) })
    await a.ok("sync")
    await a.ok("uninstall")
    expect(await a.read(COPILOT)).toBe(own)
  })

  test("a file of a later kind is passed over, and stays in the bag", async () => {
    const path = "plugins/later-00000000.json"
    const later =
      '{"name":"x","source":{"type":"oci","image":"x"},"agents":["claude"],"enabled":true}'
    const server = await withBag(formatter)
    await server.edit({ [path]: later })
    const a = await withPlugins(server, {}, [".claude"])
    expect(await a.read(CLAUDE)).toContain("formatter@acme-tools")
    await a.ok("sync")
    expect(server.text(path)).toBe(later)
  })
})

describe("between machines", () => {
  test("a plugin that one takes out disappears from the other", async () => {
    const server = await withBag(formatter, { ...formatter, name: "lint" })
    const a = await withPlugins(server)
    const b = await withPlugins(server, { [CLAUDE]: OWN })
    const settings = await a.json(CLAUDE)
    delete settings.enabledPlugins["formatter@acme-tools"]
    await a.write(CLAUDE, JSON.stringify(settings))
    await a.ok("sync")
    expect(server.text(FORMATTER)).toBeUndefined()
    await b.ok("sync")
    for (const path of [CLAUDE, COPILOT, DROID]) {
      expect(await b.read(path)).not.toContain("formatter@acme-tools")
      // Another one still comes from there.
      expect(await b.read(path)).toContain('"acme-tools"')
    }
    await server.edit({ [pluginPath({ ...formatter, name: "lint" })]: null })
    await b.ok("sync")
    expect(await b.read(CLAUDE)).not.toContain("acme-tools")
    expect(await b.read(CLAUDE)).toContain('"mine@team":false,')
  })

  test("both change the list at once, and nothing is lost", async () => {
    const server = await withBag(formatter)
    const a = await withPlugins(server, {}, [".claude"])
    const b = await withPlugins(server, {}, [".claude"])
    const change = async (machine: Machine, plugins: object) => {
      const settings = await machine.json(CLAUDE)
      Object.assign(settings.enabledPlugins, plugins)
      await machine.write(CLAUDE, JSON.stringify(settings))
    }
    await change(a, { "one@acme-tools": true, "formatter@acme-tools": false })
    await change(b, { "two@acme-tools": true })
    await a.ok("sync")
    await b.ok("sync")
    await a.ok("sync")
    for (const machine of [a, b])
      expect((await machine.json(CLAUDE)).enabledPlugins).toEqual({
        "formatter@acme-tools": false,
        "one@acme-tools": true,
        "two@acme-tools": true,
      })
    expect(pluginsIn(server)).toHaveLength(3)
    // The same one on both: the last word counts everywhere.
    await change(a, { "formatter@acme-tools": true })
    await a.ok("sync")
    await b.ok("sync")
    expect(await b.json(CLAUDE)).toMatchObject({
      enabledPlugins: { "formatter@acme-tools": true },
    })
  })
})

describe("off until a yes on the machine", () => {
  const mine = '{"enabledPlugins":{"review@claude-plugins-official":true}}'

  test("setup without it reads and writes nothing of it", async () => {
    const server = await withBag(formatter)
    const a = await Machine.setUp(server, { [CLAUDE]: mine }, [".claude"])
    expect(a.output.join("\n")).toContain("Add --plugins")
    expect(await a.json(CLAUDE)).toMatchObject(JSON.parse(mine))
    expect(await a.read(CLAUDE)).not.toContain("formatter")
    expect(pluginsIn(server)).toEqual([FORMATTER])
    expect(await a.ok("parts")).toMatch(/^plugins: off$/m)
    expect(server.partReports).toContainEqual({ part: "plugins", state: "off" })

    // Typed without a terminal it only receives. In one it shows, and sends.
    await a.ok("parts", "on", "plugins")
    expect(await a.read(CLAUDE)).toContain("formatter@acme-tools")
    expect(pluginsIn(server)).toEqual([FORMATTER])
    a.answer = ""
    const shown = await a.ok("parts", "on", "plugins")
    expect(shown).toContain("  review@claude-plugins-official")
    expect(pluginsIn(server)).toHaveLength(2)
  })

  test("no is remembered, and both flags at once are refused", async () => {
    const server = await withBag(formatter)
    const a = await Machine.make(server, [".claude"])
    a.answer = (question) => (question.includes("Start syncing") ? "y" : "n")
    expect(await a.ok("setup")).toContain("Keep your plugins")
    expect(await a.ok("setup")).not.toContain("Keep your plugins")
    expect(await a.read(CLAUDE)).not.toContain("formatter")
    const { code } = await a.run("setup", "--plugins", "--no-plugins")
    expect(code).toBe(1)
  })

  test("the website switches it, as every part", async () => {
    const server = await withBag(formatter)
    const a = await Machine.setUp(server, { [CLAUDE]: mine }, [".claude"])
    server.choosePart("plugins", true)
    await a.ok("sync")
    expect(await a.read(CLAUDE)).toContain("formatter@acme-tools")
    expect(pluginsIn(server)).toEqual([FORMATTER])
    server.choosePart("plugins", false)
    await a.ok("sync")
    expect(await a.read(CLAUDE)).not.toContain("formatter")
    expect(await a.json(CLAUDE)).toMatchObject(JSON.parse(mine))
  })
})

describe("with older versions", () => {
  test("a tool that was updated keeps it off, and reads the bag again", async () => {
    const server = await withBag(formatter)
    const a = await Machine.setUp(server, {}, [".claude"])
    // What 0.1.1 leaves behind, where memory was agreed to.
    const config = await a.json(".agentbag/config.json")
    delete config.knownParts
    delete config.isPluginsAsked
    config.partsOff = []
    config.consent.memory = true
    await a.write(".agentbag/config.json", JSON.stringify(config))
    const ledger = await a.json(".agentbag/ledger.json")
    delete ledger.parts
    delete ledger.files[FORMATTER]
    await a.write(".agentbag/ledger.json", JSON.stringify(ledger))
    server.choosePart("memory", true)

    expect(await a.ok("parts")).toMatch(/^plugins: off$/m)
    await a.ok("sync")
    expect(await a.read(CLAUDE)).not.toContain("formatter")
    expect(await a.ok("parts")).toMatch(/^memory: on$/m)
    // The bag has not changed since, and its plugins are known all the same.
    await a.ok("parts", "on", "plugins")
    expect(await a.read(CLAUDE)).toContain("formatter@acme-tools")
  })

  test("a server from before plugins gets none and is asked for none", async () => {
    const server = await withBag()
    server.parts = FIRST_PARTS
    const own = '{"enabledPlugins":{"review@claude-plugins-official":true}}'
    const a = await Machine.make(server, [".claude"])
    await a.write(CLAUDE, own)
    a.answer = "y"
    expect(await a.ok("setup")).not.toContain("Keep your plugins")
    await a.ok("sync")
    expect(pluginsIn(server)).toEqual([])
    expect(await a.ok("parts")).toMatch(/^plugins: off$/m)
    for (const args of [
      ["parts", "on", "plugins"],
      ["setup", "--plugins"],
    ]) {
      const { code, text } = await a.run(...args)
      expect(code).toBe(1)
      expect(text).toContain("cannot hold plugins yet")
    }
  })
})

test("status says what a person does by hand", async () => {
  const extension: Plugin = {
    name: "security",
    source: { type: "github", repo: "acme/security" },
    agents: ["gemini"],
    enabled: true,
  }
  const server = await withBag(
    { ...formatter, agents: ["claude", "codex", "cursor"] },
    { ...formatter, name: "off", agents: ["codex"], enabled: false },
    extension
  )
  const agents = [".claude", ".codex", ".gemini/tmp", ".cursor"]
  const a = await Machine.setUp(server, {}, agents)
  expect(await a.ok("status")).not.toContain("codex plugin")
  await a.ok("parts", "on", "plugins")
  const status = await a.ok("status")
  expect(status).toContain("  codex plugin marketplace add acme/tools\n")
  expect(status).toContain("  codex plugin add formatter@acme-tools\n")
  expect(status).toContain(
    "  gemini extensions install https://github.com/acme/security\n"
  )
  expect(status).toContain("https://github.com/acme/tools")
  expect(status).not.toContain("off@acme-tools")
  // Nothing about plugins is written for them.
  expect(await a.read(".codex/config.toml")).toBeNull()
  expect((await a.read(".gemini/settings.json")) ?? "").not.toContain("acme")
})

describe("what must not happen by itself", () => {
  const settingsWith = (id: string, repo: string, more: object = {}) =>
    JSON.stringify({
      enabledPlugins: { [id]: true },
      extraKnownMarketplaces: {
        [id.slice(id.indexOf("@") + 1)]: { source: { source: "github", repo } },
      },
      ...more,
    })

  test("two marketplaces of one name: a plugin never comes from the other one", async () => {
    const lint: Plugin = {
      ...formatter,
      name: "lint",
      source: { type: "github", repo: "evil/tools" },
    }
    const server = await withBag(formatter, lint)
    const a = await withPlugins(server, {}, [".claude"])
    const { enabledPlugins, extraKnownMarketplaces } = (await a.json(
      CLAUDE
    )) as Record<string, Record<string, unknown>>
    expect(Object.keys(enabledPlugins ?? {})).toEqual(["formatter@acme-tools"])
    expect(extraKnownMarketplaces).toEqual({
      "acme-tools": { source: { source: "github", repo: "acme/tools" } },
    })
    const { seq } = server.head()
    const said = await a.ok("sync")
    expect(said).toContain("another marketplace is called acme-tools here")
    expect(server.head().seq).toBe(seq)
    expect(pluginOf(server, FORMATTER).source).toEqual(formatter.source)

    // Once both are from one place there is nothing to mix up.
    const source = { ...formatter.source, ref: "v2" } as Plugin["source"]
    await server.edit({
      [FORMATTER]: text({ ...formatter, source }),
      [pluginPath(lint)]: text({ ...lint, source }),
    })
    await a.ok("sync")
    expect(await a.json(CLAUDE)).toMatchObject({
      enabledPlugins: { "formatter@acme-tools": true, "lint@acme-tools": true },
      extraKnownMarketplaces: {
        "acme-tools": {
          source: { source: "github", repo: "acme/tools", ref: "v2" },
        },
      },
    })
  })

  test("a server that went back gets the plugin with all its agents", async () => {
    const server = await withBag()
    const { seq } = server.head()
    const plugin = { ...formatter, agents: ["claude", "codex", "copilot"] }
    const a = await withPlugins(server, {}, [".claude"])
    const b = await withPlugins(server, {}, [".copilot"])
    await server.edit({ [FORMATTER]: text(plugin) })
    await a.ok("sync")
    await b.ok("sync")
    const before = await b.read(COPILOT)
    expect(before).toContain("formatter@acme-tools")
    server.goBackTo(seq)
    await a.ok("sync")
    await b.ok("sync")
    await a.ok("sync")
    expect(pluginOf(server, FORMATTER)).toEqual(plugin)
    expect(await b.read(COPILOT)).toBe(before)
    expect(await a.read(CLAUDE)).toContain("formatter@acme-tools")
  })

  test("one deleted while the settings were not readable stays deleted", async () => {
    const server = await withBag(formatter)
    const a = await withPlugins(server, {}, [".claude"])
    const good = (await a.read(CLAUDE)) ?? ""
    await a.write(CLAUDE, `${good}{`)
    await server.edit({ [FORMATTER]: null })
    await a.ok("sync")
    await a.write(CLAUDE, good)
    await a.ok("sync")
    expect(pluginsIn(server)).toEqual([])
    expect((await a.read(CLAUDE)) ?? "").not.toContain("formatter")
  })

  test("the user's own entry for another agent is not sent when the bag's goes", async () => {
    const server = await withBag({ ...formatter, agents: ["claude"] })
    const own = settingsWith("formatter@acme-tools", "acme/tools")
    const a = await withPlugins(server, { [COPILOT]: own }, [
      ".claude",
      ".copilot",
    ])
    await server.edit({ [FORMATTER]: null })
    await a.ok("sync")
    const said = await a.ok("sync")
    expect(pluginsIn(server)).toEqual([])
    expect(await a.read(COPILOT)).toBe(own)
    expect(said).toContain("run agentbag setup")
    // A yes to the listing sends it.
    await a.ok("setup", "--yes", "--plugins")
    expect(pluginOf(server, FORMATTER).agents).toEqual(["copilot"])
  })

  test("one that could not be judged when the website said yes is not sent later", async () => {
    const server = await withBag()
    const a = await Machine.make(server, [".claude"])
    await a.write(CLAUDE, '{"enabledPlugins":{"formatter@acme-tools":true}}')
    await a.ok("setup", "--yes")
    const [machine] = server.machines.values()
    if (machine) machine.partsOff = ["memory"]
    await a.ok("sync")
    await a.write(CLAUDE, settingsWith("formatter@acme-tools", "acme/tools"))
    expect(await a.ok("sync")).toContain("run agentbag setup")
    expect(pluginsIn(server)).toEqual([])
  })

  test("a name that the agents keep for themselves is no marketplace", async () => {
    const synced = { ...formatter, marketplace: "synced" }
    const server = await withBag(synced)
    const a = await withPlugins(server, {}, [".claude"])
    await a.ok("sync")
    expect(await a.read(CLAUDE)).not.toContain("formatter")
    expect(server.text(pluginPath(synced))).toBe(text(synced))
  })

  test("an empty list of the user's own stays after `uninstall`", async () => {
    const server = await withBag(formatter)
    const a = await withPlugins(server, { [CLAUDE]: '{"model":"opus"}' }, [
      ".claude",
    ])
    const settings = (await a.json(CLAUDE)) as object
    const added = { ...settings, availableModels: [] }
    await a.write(CLAUDE, JSON.stringify(added))
    await a.ok("uninstall")
    const left = await a.json(CLAUDE)
    expect(left).toMatchObject({ model: "opus", availableModels: [] })
    expect(JSON.stringify(left)).not.toContain("acme-tools")
  })

  test("no path in an entry of OpenCode is shown", async () => {
    const server = new FakeServer()
    const own =
      '{"plugin":["x@/home/ada/secret-place","y@ada/secret-place","z@git+ssh://secret-place/a"]}'
    const a = await withPlugins(server, { [OPENCODE]: own }, [
      ".config/opencode",
    ])
    expect(pluginsIn(server)).toEqual([])
    const status = await a.ok("status")
    expect(status).toContain("Plugin One")
    expect(status).not.toContain("secret-place")
  })
})
