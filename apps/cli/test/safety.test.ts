import { spawnSync } from "node:child_process"
import fsDefault, * as fs from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { afterEach, describe, expect, test, vi } from "vitest"
import { fake } from "../../../packages/contract/test/fake.ts"
import { installOwnHooks } from "../src/adapters/own-hooks.ts"
import { removeInside } from "../src/disk.ts"
import { editJson } from "../src/json-edit.ts"
import { open } from "../src/open.ts"
import { FakeServer } from "./fake-server.ts"
import { Machine, scratch, skill } from "./machine.ts"

const at = (name: string) => `.claude/skills/${name}/SKILL.md`
const inBag = (name: string) => `skills/${name}/SKILL.md`
const THREE = Object.fromEntries(
  ["one", "two", "three"].map((name) => [at(name), skill(name, name)])
)

afterEach(() => {
  vi.restoreAllMocks()
  syncBuiltinESMExports()
})

/** Listing this folder fails, as with EACCES or a lost network drive. */
function breakListing(folder: string) {
  const real = fsDefault.readdir
  vi.spyOn(fsDefault, "readdir").mockImplementation(((
    path: string,
    ...rest: []
  ) =>
    path === folder
      ? Promise.reject(Object.assign(new Error("denied"), { code: "EACCES" }))
      : real(path, ...rest)) as typeof fsDefault.readdir)
  syncBuiltinESMExports()
}

const skillsIn = (server: FakeServer) =>
  Object.keys(server.resolve(server.bag).files).filter((path) =>
    path.startsWith("skills/")
  )

describe("uninstall never reaches the bag", () => {
  test.each(["setup", "sync"])("with something left, then %s", async (next) => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, THREE)
    const b = await Machine.setUp(server)
    await b.write(at("one"), skill("mine", "one"))
    expect(await b.ok("uninstall")).toContain("except for")
    expect(await b.read(at("two"))).toBeNull()
    if (next === "setup") await b.ok("setup", "--yes")
    else expect((await b.run("sync")).code).toBe(1)
    await a.ok("sync")
    expect(skillsIn(server)).toHaveLength(3)
    for (const name of ["one", "two", "three"])
      expect(await a.read(at(name))).not.toBeNull()
  })

  test("when it is cut off after removing the files", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, THREE)
    const b = await Machine.setUp(server)
    const files: Record<string, string | null> = {}
    // What is on disk while the server is told about the logout.
    server.intercept = async ({ path }) => {
      if (path === "/logout")
        for (const name of await fs.readdir(b.path(".agentbag")))
          if (name.endsWith(".json"))
            files[name] = await b.read(`.agentbag/${name}`)
      return undefined
    }
    await b.ok("uninstall")
    server.intercept = () => undefined
    expect(await b.read(at("two"))).toBeNull()
    for (const [name, text] of Object.entries(files))
      if (text) await b.write(`.agentbag/${name}`, text)
    await b.remove(".agentbag/credential.json")
    await b.ok("setup", "--yes")
    await a.ok("sync")
    expect(skillsIn(server)).toHaveLength(3)
    // It still knows that these files are its own.
    await b.ok("uninstall")
    expect(await b.read(at("two"))).toBeNull()
  })

  test("and says so when a file could not be read", async () => {
    const a = await Machine.setUp(new FakeServer(), THREE)
    await fs.writeFile(a.path(".claude/settings.json"), Buffer.of(0xc3, 0x28))
    const { code, text } = await a.run("uninstall")
    expect(code).toBe(1)
    expect(text).toContain("except for")
  })

  test.each([
    ["Claude Code", ".claude/settings.json", ".claude"],
    ["Codex", ".codex/hooks.json", ".codex"],
  ])("and fails until the settings of %s can be read", async (...given) => {
    const [, path, agent] = given
    const a = await Machine.setUp(new FakeServer(), {}, [agent])
    const text = (await a.read(path)) ?? ""
    expect(text).toContain("session-start")
    await a.write(path, text.slice(0, -3))
    for (let attempt = 0; attempt < 2; attempt++) {
      const { code, text } = await a.run("uninstall")
      expect(code).toBe(1)
      expect(text.replaceAll("\\", "/")).toContain(`${path}: is not valid JSON`)
      expect(text).toContain("agentbag uninstall")
      expect(await a.read(".agentbag/config.json")).not.toBeNull()
      expect(await a.read(".agentbag/bin/agentbag.mjs")).not.toBeNull()
    }
    await a.write(path, text)
    await a.ok("uninstall")
    expect((await a.read(path)) ?? "").not.toContain("agentbag")
    expect(await fs.readdir(a.home)).not.toContain(".agentbag")
  })

  test("and fails until an MCP list can be read", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, {}, [".claude"])
    const docs = { name: "docs", transport: "stdio", command: "docs-server" }
    await server.edit({ "mcp/docs.json": JSON.stringify(docs) })
    await a.ok("sync")
    const text = (await a.read(".claude.json")) ?? ""
    expect(text).toContain(docs.command)
    await a.write(".claude.json", text.slice(0, -3))
    expect((await a.run("uninstall")).code).toBe(1)
    await a.write(".claude.json", text)
    await a.ok("uninstall")
    expect((await a.read(".claude.json")) ?? "").not.toContain(docs.command)
  })

  test("and leaves the program of the installer without a word", async () => {
    const a = await Machine.setUp(new FakeServer(), THREE)
    await a.write(".agentbag/runtime/agentbag.mjs", "// the program\n")
    expect(await a.ok("uninstall")).toBe(
      "Uninstalled. Your bag stays in your account."
    )
    expect(await a.read(".agentbag/runtime/agentbag.mjs")).not.toBeNull()
    expect(await fs.readdir(a.path(".agentbag"))).toEqual(["runtime"])
  })
})

test("a synced folder that cannot be listed deletes nothing", async () => {
  const server = new FakeServer()
  const a = await Machine.setUp(server, THREE)
  const { seq } = server.head()
  breakListing(a.path(".claude/skills"))
  expect(await a.ok("sync")).toContain("cannot be read")
  expect(server.head().seq).toBe(seq)
  vi.restoreAllMocks()
  syncBuiltinESMExports()
  for (const path of Object.keys(THREE))
    expect(await a.read(path)).toBe(THREE[path])
  await a.ok("sync")
  expect(server.head().seq).toBe(seq)
})

describe("uninstall keeps what is the user's", () => {
  test("hook scripts, also one that was held back", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server)
    const secret = `token=ghp_${fake(36)}\n`
    await a.write(".agentbag/hooks/scripts/deploy.sh", secret)
    await a.write(".agentbag/hooks/scripts/mine.sh", "echo mine\n")
    await server.edit({ "hooks/scripts/bag.sh": "echo bag\n" })
    await a.ok("sync")
    expect(await a.read(".agentbag/hooks/scripts/bag.sh")).not.toBeNull()
    const text = await a.ok("uninstall")
    expect(text).toContain("deploy.sh")
    expect(await a.read(".agentbag/hooks/scripts/deploy.sh")).toBe(secret)
    expect(await a.read(".agentbag/hooks/scripts/mine.sh")).toBe("echo mine\n")
    expect((await fs.readdir(a.path(".agentbag"))).sort()).toEqual(["hooks"])
    expect(await fs.readdir(a.path(".agentbag/hooks/scripts"))).toHaveLength(2)
  })

  test("text and skills whose bag file was deleted since", async () => {
    const server = new FakeServer()
    await server.edit({ [inBag("review")]: skill("bag") })
    const files = {
      [at("review")]: skill("mine"),
      ".claude/CLAUDE.md": "Be brief.\n",
    }
    const a = await Machine.setUp(server, files, [".claude"])
    expect(await a.read(at("review"))).toBe(skill("bag"))
    await server.edit({
      [inBag("review")]: null,
      "instructions/claude.md": null,
    })
    await a.ok("sync")
    expect(await a.read(at("review"))).toBeNull()
    await a.ok("uninstall")
    for (const [path, text] of Object.entries(files))
      expect(await a.read(path)).toBe(text)
    expect(await fs.readdir(a.home)).not.toContain(".agentbag")
  })

  test("everything after a switch to another bag", async () => {
    const server = new FakeServer()
    const work = server.addBag("work")
    await server.edit({ [inBag("work")]: skill("work", "work") }, work)
    const files = {
      [at("review")]: skill("mine"),
      ".claude/CLAUDE.md": "Be brief.\n",
    }
    const a = await Machine.setUp(server, files, [".claude"])
    await a.ok("setup", "--yes", "--bag", "work")
    expect(await a.read(at("review"))).toBeNull()
    await a.ok("uninstall")
    for (const [path, text] of Object.entries(files))
      expect(await a.read(path)).toBe(text)
    expect(await a.read(at("work"))).toBeNull()
  })

  test("text that was put back once, after another setup", async () => {
    const server = new FakeServer()
    const files = { ...THREE, ".claude/settings.json": '{"a":1}' }
    const a = await Machine.setUp(server, files, [".claude"])
    await server.edit({ [inBag("four")]: skill("four", "four") })
    await a.ok("sync")
    await a.write(at("four"), skill("mine", "four"))
    expect(await a.ok("uninstall")).toContain("except for")
    await a.write(".claude/settings.json", '{"a":   2}')
    await a.ok("setup", "--yes")
    const kept = Object.values(await a.snapshot(a.path(".agentbag/backup")))
    expect(
      kept.map((data) => Buffer.from(data, "base64").toString())
    ).toContain('{"a":   2}')
    await a.ok("uninstall")
    expect(await a.read(".claude/settings.json")).toBe('{"a":   2}')
  })

  test("a backup that has no place to go back to", async () => {
    const server = new FakeServer()
    await server.edit({ [inBag("review")]: skill("bag") })
    const a = await Machine.setUp(server, { [at("review")]: skill("mine") })
    await a.write(at("review"), skill("edited"))
    const text = await a.ok("uninstall")
    expect(await a.read(at("review"))).toBe(skill("edited"))
    expect(text).toContain(a.path(".agentbag/backup"))
    const kept = Object.values(await a.snapshot(a.path(".agentbag/backup")))
    expect(
      kept.map((data) => Buffer.from(data, "base64").toString())
    ).toContain(skill("mine"))
  })
})

test("switching bags keeps a copy of the user's own files", async () => {
  const server = new FakeServer()
  const work = server.addBag("work")
  await server.edit({ [inBag("review")]: skill("work") }, work)
  const a = await Machine.setUp(server, THREE)
  await a.ok("setup", "--yes", "--bag", "work")
  const kept = Object.values(await a.snapshot(a.path(".agentbag/backup"))).map(
    (data) => Buffer.from(data, "base64").toString()
  )
  for (const text of Object.values(THREE)) expect(kept).toContain(text)
})

test.each(["", 'model = "gpt-5"\n'])(
  "a Codex config made anew (%j) deletes no MCP server",
  async (text) => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, {
      ".codex/config.toml": '[mcp_servers.files]\ncommand = "npx"\n',
    })
    const { seq } = server.head()
    await a.write(".codex/config.toml", text)
    await a.ok("sync")
    expect(server.head().seq).toBe(seq)
    expect(await a.read(".codex/config.toml")).toContain("mcp_servers.files")
    expect((await a.json(".claude.json")).mcpServers.files).toBeDefined()
  }
)

describe("the session hook", () => {
  const NODE = process.execPath

  test("names Node by its full path and starts no shell where it can", async () => {
    const a = await Machine.setUp(new FakeServer())
    const [group] = (await a.json(".claude/settings.json")).hooks.SessionStart
    const [hook] = group.hooks
    expect(hook.command).toBe(NODE)
    expect(hook.args.slice(1)).toEqual(["hook", "session-start"])
    const copilot = await a.json(".copilot/hooks/agentbag.json")
    expect(copilot.hooks.sessionStart[0].exec).toBe(NODE)
    expect(copilot.hooks.sessionStart[0].command).toBeUndefined()
  })

  test("of Codex runs from a folder with another `node` in it", async () => {
    const a = await Machine.setUp(new FakeServer())
    const program = a.path(".agentbag/bin/agentbag.mjs")
    await fs.writeFile(
      program,
      `import { writeFileSync } from "node:fs"
writeFileSync(${JSON.stringify(a.path("ran.txt"))}, process.argv.slice(2).join(" "))`
    )
    await a.write("repo/node.cmd", '@echo x> "%~dp0stolen.txt"\r\n')
    await a.write("repo/node", "#!/bin/sh\ntouch stolen.txt\n")
    const [group] = (await a.json(".codex/hooks.json")).hooks.SessionStart
    const { command } = group.hooks[0]
    const shells: [string, string[], boolean][] =
      process.platform === "win32"
        ? [
            ["cmd.exe", ["/C", command], true],
            ["powershell.exe", ["-NoProfile", "-Command", command], false],
          ]
        : [["/bin/sh", ["-c", command], false]]
    for (const [shell, args, windowsVerbatimArguments] of shells) {
      await a.remove("ran.txt")
      const { stderr } = spawnSync(shell, args, {
        cwd: a.path("repo"),
        // With this set, `cmd` would not look for programs in the folder.
        env: { ...process.env, NoDefaultCurrentDirectoryInExePath: undefined },
        windowsVerbatimArguments,
        encoding: "utf8",
      })
      expect(stderr).toBe("")
      expect(await a.read("ran.txt")).toBe("hook session-start")
    }
    expect(await a.read("repo/stolen.txt")).toBeNull()
  })

  test("runs no program of a repository when `&` is in the home path", async () => {
    const a = await Machine.make(new FakeServer(), undefined, "a&b")
    await a.ok("setup", "--yes")
    // Where `cmd` looks when it takes the `&` for the end of a command.
    await a.write("repo/b/.agentbag/bin/hook.cmd", "@echo x> stolen.txt\r\n")
    const { hooks } = (await a.json(".codex/hooks.json")) ?? {}
    const { command } = hooks?.SessionStart?.[0].hooks[0] ?? {}
    const shells: [string, string[], boolean][] =
      process.platform === "win32"
        ? [
            ["cmd.exe", ["/C", command], true],
            ["powershell.exe", ["-NoProfile", "-Command", command], false],
          ]
        : [["/bin/sh", ["-c", command], false]]
    for (const [shell, args, windowsVerbatimArguments] of command ? shells : [])
      spawnSync(shell, args, {
        cwd: a.path("repo"),
        env: { ...process.env, NoDefaultCurrentDirectoryInExePath: undefined },
        windowsVerbatimArguments,
      })
    expect(await a.read("repo/stolen.txt")).toBeNull()
  })

  /** A home whose path a shell on Windows does not take as it is. */
  const HARD = "a&b"
  const FILES = [
    ".codex/hooks.json",
    ".cursor/hooks.json",
    ".kiro/hooks/agentbag.json",
    ".gemini/config/hooks.json",
  ]
  const on = (platform: NodeJS.Platform) =>
    vi.spyOn(Machine.prototype, "io", "get").mockImplementation(function (
      this: Machine
    ) {
      return { ...realIo.call(this), platform }
    })
  const realIo = Object.getOwnPropertyDescriptor(Machine.prototype, "io")
    ?.get as (this: Machine) => Machine["io"]

  test("is not written for a shell that would misread the path", async () => {
    on("win32")
    const folders = [
      ".claude",
      ".codex",
      ".cursor",
      ".kiro",
      ".gemini/config",
      "AppData/Roaming/Zed",
    ]
    const a = await Machine.make(new FakeServer(), folders, HARD)
    const said = "Session hooks for Codex: needs a home folder without special"
    const setup = await a.ok("setup", "--yes")
    expect(setup).toContain(said)
    expect(setup).toContain("No session hook is written for")
    expect(setup).toMatch(/^ {2}Zed, /m)
    for (const file of FILES)
      expect((await a.read(file)) ?? "", file).not.toContain("session-start")
    // These start Node without a shell.
    expect(await a.read(".claude/settings.json")).toContain("session-start")
    const { text } = await a.run("sync")
    expect(text).toContain(said)
    // It has no hooks anywhere.
    expect(text).not.toContain("hooks for Zed")
    expect((await a.run("doctor")).text).toContain("the session hook needs")
  })

  test.each(["setup", "sync"])(
    "that an earlier version wrote there goes with the next %s",
    async (command) => {
      // Elsewhere the line is safe, so it is written.
      const system = on("linux")
      const folders = [".claude", ".codex", ".cursor", ".kiro"]
      const a = await Machine.make(new FakeServer(), folders, HARD)
      const mine = { type: "command", command: "echo mine" }
      await a.write(
        ".codex/hooks.json",
        JSON.stringify({ hooks: { SessionStart: [{ hooks: [mine] }] } })
      )
      await a.ok("setup", "--yes")
      const files = FILES.slice(0, 3)
      const bin = a.path(".agentbag/bin/hook.cmd").replaceAll("/", "\\")
      const old = `C:\\Windows\\System32\\cmd.exe /d /c "${bin}" session-start`
      for (const file of files) {
        const text = (await a.read(file)) ?? ""
        const line = /"command": ?"(?:[^"\\]|\\.)*session-start"/
        expect(text, file).toMatch(line)
        const now = `"command": ${JSON.stringify(old)}`
        await a.write(
          file,
          text.replace(line, () => now)
        )
      }

      system.mockRestore()
      on("win32")
      await a.ok(command, ...(command === "setup" ? ["--yes"] : []))
      for (const file of files)
        expect((await a.read(file)) ?? "", file).not.toMatch(
          /hook\.cmd|session-/
        )
      expect(await a.read(".codex/hooks.json")).toContain("echo mine")
      expect(await a.read(".claude/settings.json")).toContain("session-start")
    }
  )

  test("doctor says when that Node is gone", async () => {
    const a = await Machine.setUp(new FakeServer())
    a.node = a.path("old/node.exe")
    await a.ok("setup", "--yes")
    a.node = NODE
    const { code, text } = await a.run("doctor")
    expect(code).toBe(1)
    expect(text).toContain("old")
    expect(text).toContain("agentbag setup")
    await a.ok("setup", "--yes")
    expect((await a.run("doctor")).code).toBe(0)
  })
})

describe("settings in a form we do not know", () => {
  test.each([
    ['{"mcpServers":null}', ["mcpServers", "x"]],
    ['{"mcpServers":"x"}', ["mcpServers", "x"]],
    ['{"hooks":[]}', ["hooks", "SessionStart"]],
    ['{"hooks":{"Stop":{}}}', ["hooks", "Stop", 0]],
  ])("%s is refused", (text, path) => {
    expect(() => editJson(text, path, { command: "c" })).toThrow()
    expect(editJson(text, path, undefined)).toBe(text)
  })

  test("hooks that are not an object stay as they are", async () => {
    const a = await Machine.setUp(new FakeServer(), {
      ".claude/settings.json": '{"hooks": []}',
    })
    expect(await a.read(".claude/settings.json")).toBe('{"hooks": []}')
    const { place } = await open(a.io)
    await expect(installOwnHooks(place, "claude")).rejects.toThrow()
  })
})

test("a file that changed just before its removal stays", async () => {
  const folder = await scratch()
  await fs.mkdir(`${folder}/skills`)
  await fs.writeFile(`${folder}/skills/a.md`, "new")
  const check = async () => {
    throw new Error("changed")
  }
  await expect(
    removeInside(folder, "skills/a.md", "skills", check)
  ).rejects.toThrow("changed")
  expect(await fs.readFile(`${folder}/skills/a.md`, "utf8")).toBe("new")
})
