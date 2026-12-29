import { describe, expect, test } from "vitest"
import {
  isSameSource,
  Plugin,
  PluginInput,
  PluginSource,
  parseBagPath,
  plainSource,
  pluginCommands,
  pluginPath,
} from "../src/index.ts"

const github = { type: "github", repo: "acme/tools" } as const
const formatter = {
  name: "formatter",
  marketplace: "acme-tools",
  source: github,
  agents: ["claude", "copilot"],
  enabled: true,
}
const npm = {
  name: "@acme/notify",
  source: { type: "npm", package: "@acme/notify", version: "1.2.3" },
  agents: ["opencode"],
  enabled: true,
}
const extension = {
  name: "security",
  source: { type: "github", repo: "acme/security", ref: "v2" },
  agents: ["gemini"],
  enabled: true,
}

describe("a plugin of a bag", () => {
  test.each([formatter, npm, extension])("$name is taken", (plugin) => {
    expect(PluginInput.parse(plugin)).toEqual(plugin)
  })

  test.each([
    ["no agent", { agents: [] }],
    ["an agent twice", { agents: ["claude", "claude"] }],
    ["an agent that takes another kind", { agents: ["claude", "opencode"] }],
    ["an agent that has no plugins", { agents: ["amp"] }],
    [
      "a git address without a marketplace",
      {
        marketplace: undefined,
        source: { type: "git", url: "https://git.example.com/a/b" },
      },
    ],
    ["a name with a command in it", { name: "a; rm -rf ~" }],
    ["a name that is a flag", { name: "--force" }],
    ["a marketplace that is a path", { marketplace: "../tools" }],
    ["a name that agents use themselves", { marketplace: "skills-dir" }],
    [
      "an npm package with a marketplace",
      { name: "x", source: { type: "npm", package: "x" } },
    ],
  ])("%s is refused", (_, change) => {
    expect(PluginInput.safeParse({ ...formatter, ...change }).success).toBe(
      false
    )
  })

  test("a later tool's agents and keys are kept when it is read", () => {
    const later = { ...formatter, agents: ["claude", "someday"], note: "x" }
    expect(Plugin.parse(later)).toEqual(later)
  })

  test.each([
    { type: "github", repo: "../../etc" },
    { type: "github", repo: "acme/tools --sparse x" },
    { type: "github", repo: "acme/tools", ref: "--upload-pack=x" },
    { type: "github", repo: "acme/tools", ref: "a..b" },
    { type: "github", repo: "acme/tools", token: "x" },
    { type: "git", url: "http://git.example.com/a/b.git" },
    { type: "git", url: "https://user:pass@git.example.com/a/b.git" },
    { type: "git", url: "https://token@git.example.com/a/b.git" },
    { type: "git", url: "https://git.example.com/a/b.git?key=1" },
    { type: "git", url: "https://git.example.com/a/b.git#main" },
    { type: "git", url: "https://git.example.com/$(id)/b" },
    { type: "git", url: "https://localhost/a/b.git" },
    { type: "git", url: "https://git.office.internal/a/b.git" },
    { type: "git", url: "https://nas.local:8443/a/b.git" },
    { type: "git", url: "https://192.168.1.4/a/b.git" },
    { type: "git", url: "ssh://git@example.com/a/b.git" },
    { type: "directory", path: "/home/me/tools" },
    { type: "npm", package: "x", version: "latest" },
    { type: "npm", package: "x", version: "^1.0.0" },
    { type: "npm", package: "-x" },
  ])("%j is not a public source", (source) => {
    expect(PluginSource.safeParse(source).success).toBe(false)
  })

  test("its file has a name of its own that every tool computes the same", () => {
    expect(pluginPath(PluginInput.parse(formatter))).toBe(
      "plugins/formatter-0a6db7c8.json"
    )
    const paths = [
      formatter,
      { ...formatter, marketplace: "other" },
      { ...formatter, name: "Formatter" },
      npm,
      extension,
    ].map((each) => pluginPath(PluginInput.parse(each)))
    expect(new Set(paths).size).toBe(paths.length)
    for (const path of paths) expect(parseBagPath(path)?.kind).toBe("plugin")
    // A long name still fits.
    const long = { ...npm, name: "a".repeat(200) }
    long.source = { ...npm.source, package: long.name }
    expect(parseBagPath(pluginPath(PluginInput.parse(long)))).not.toBeNull()
  })

  test("the same place is known in either form", () => {
    const git = (url: string) => ({ type: "git", url }) as const
    expect(plainSource(git("https://github.com/acme/tools.git"))).toEqual(
      github
    )
    expect(isSameSource(git("https://github.com/Acme/tools"), github)).toBe(
      true
    )
    expect(isSameSource({ ...github, ref: "v1" }, github)).toBe(false)
    expect(
      isSameSource(
        git("https://git.example.com/a/b"),
        git("https://git.example.com/a/b.git")
      )
    ).toBe(true)
  })

  test("the commands are for the agents that need one", () => {
    const pinned = { ...formatter, source: { ...github, ref: "v1" } }
    expect(pluginCommands(PluginInput.parse(pinned), "codex")).toEqual([
      "codex plugin marketplace add acme/tools --ref v1",
      "codex plugin add formatter@acme-tools",
    ])
    expect(pluginCommands(PluginInput.parse(extension), "gemini")).toEqual([
      "gemini extensions install https://github.com/acme/security --ref v2",
    ])
    expect(pluginCommands(PluginInput.parse(formatter), "cursor")).toEqual([])
  })
})
