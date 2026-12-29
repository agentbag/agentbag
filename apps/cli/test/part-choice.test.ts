import * as fs from "node:fs/promises"
import { BAG_HOOKS_PLACEHOLDER, type BagPart } from "@agentbag/contract"
import { describe, expect, test } from "vitest"
import { FakeServer } from "./fake-server.ts"
import { Machine, skill } from "./machine.ts"

const APP = "https://git.test/ada/app.git"
const QUESTION = "Keep Claude Code's memory"

/** Text that must never leave the machine without a yes. */
const PRIVATE = "PRIVATE"

/** Memory and plugins are off until a yes, and have tests of their own. */
type TestedPart = Exclude<BagPart, "memory" | "plugins">

/** What the user has before AgentBag comes, for each part. */
const OWN: Record<TestedPart, Record<string, string>> = {
  skills: {
    ".claude/skills/own/SKILL.md": skill("own", "own"),
    ".agents/skills/own/SKILL.md": skill("own", "own"),
  },
  instructions: {
    ".claude/CLAUDE.md": "Claude text.\n",
    ".codex/AGENTS.md": "Codex text.\n",
  },
  mcp: {
    ".claude.json": '{"numStartups":3}\n',
    ".codex/config.toml":
      '# mine\nmodel = "gpt-5"\n\n[mcp_servers.files]\ncommand = "npx"\n',
  },
  hooks: {
    ".claude/settings.json": '{ "model": "opus" }\n',
  },
}
const FROM_BAG = {
  "skills/review/SKILL.md": skill("bag"),
  "instructions/shared.md": "From the bag.\n",
  "mcp/docs.json":
    '{"name":"docs","transport":"http","url":"https://docs.test/mcp"}',
  "hooks/hello.json": `{"name":"hello","event":"stop","command":"node ${BAG_HOOKS_PLACEHOLDER}/hello.mjs"}`,
  "hooks/scripts/hello.mjs": "console.log(1)\n",
}
/** Where each part shows on a machine with Claude Code and Codex. */
const SIGNS: Record<TestedPart, [string, string][]> = {
  skills: [
    [".claude/skills/review/SKILL.md", "bag"],
    [".agents/skills/review/SKILL.md", "bag"],
  ],
  instructions: [
    [".claude/CLAUDE.md", "From the bag."],
    [".codex/AGENTS.md", "From the bag."],
  ],
  mcp: [
    [".claude.json", "docs.test"],
    [".codex/config.toml", "docs.test"],
  ],
  hooks: [
    [".claude/settings.json", "hello.mjs"],
    [".codex/hooks.json", "hello.mjs"],
    [".agentbag/hooks/scripts/hello.mjs", "console.log"],
  ],
}
const PARTS = Object.keys(OWN) as TestedPart[]

async function shows(machine: Machine, part: keyof typeof SIGNS) {
  const found = []
  for (const [path, text] of SIGNS[part])
    found.push((await machine.read(path))?.includes(text) ?? false)
  return found
}

async function withBag() {
  const server = new FakeServer()
  await server.edit(FROM_BAG)
  return server
}

/** A repository that Claude Code was used in. Gives its memory folder. */
async function project(machine: Machine, name = "app", remote?: string) {
  const repo = machine.path(`code/${name}`)
  await fs.mkdir(repo, { recursive: true })
  if (remote) await addRemote(machine, name, remote)
  const { projects = {}, ...rest } = (await machine.json(".claude.json")) ?? {}
  await machine.write(
    ".claude.json",
    JSON.stringify({ ...rest, projects: { ...projects, [repo]: {} } })
  )
  return `.claude/projects/${repo.replace(/[^a-zA-Z0-9]/g, "-")}/memory`
}

const addRemote = (machine: Machine, name: string, remote: string) =>
  machine.write(
    `code/${name}/.git/config`,
    `[remote "origin"]\n\turl = ${remote}\n`
  )

const memoryIn = (server: FakeServer) =>
  Object.keys(server.head().manifest).filter((path) =>
    path.startsWith("memory/")
  )

/** All that the server has ever got. */
const received = (server: FakeServer) =>
  [...server.blobs.values()].map((each) => Buffer.from(each).toString("utf8"))

describe("the question about memory at the first setup", () => {
  async function withMemory() {
    const server = new FakeServer()
    const a = await Machine.make(server, [".claude"])
    const folder = await project(a, "app", APP)
    await a.write(`${folder}/MEMORY.md`, "A fact.\n")
    return { server, a, folder }
  }
  const answers = (memory: string) => (question: string) =>
    question.includes(QUESTION) ? memory : "y"

  test("yes sends it, after showing what it is", async () => {
    const { server, a, folder } = await withMemory()
    let seen = ""
    a.answer = (question) => {
      if (question.includes(QUESTION)) return "y"
      // The last answer before the first upload.
      seen = a.output.join("\n")
      expect(server.blobs.size).toBe(0)
      return "y"
    }
    const text = await a.ok("setup")
    expect(text).toContain("parts off memory")
    expect(text).toContain("remote address")
    expect(seen).toContain(a.path(folder))
    expect(memoryIn(server)).toHaveLength(1)

    a.answer = "y"
    expect(await a.ok("setup")).not.toContain(QUESTION)
    expect(memoryIn(server)).toHaveLength(1)
  })

  test.each(["", "n", "what?"])("%j is no, and is remembered", async (no) => {
    const { server, a } = await withMemory()
    a.answer = answers(no)
    expect(await a.ok("setup")).toContain(QUESTION)
    expect(await a.ok("setup")).not.toContain(QUESTION)
    await a.ok("sync")
    expect(received(server)).not.toContain("A fact.\n")
  })

  test("a no to the setup itself sends nothing and remembers nothing", async () => {
    const { server, a } = await withMemory()
    a.answer = (question) => (question.includes(QUESTION) ? "y" : "n")
    expect((await a.run("setup")).code).toBe(1)
    expect(server.blobs.size).toBe(0)
    a.answer = answers("n")
    expect(await a.ok("setup")).toContain(QUESTION)
  })

  test("the flags answer it", async () => {
    const yes = await withMemory()
    yes.a.answer = "y"
    expect(await yes.a.ok("setup", "--memory")).not.toContain(QUESTION)
    expect(memoryIn(yes.server)).toHaveLength(1)

    const no = await withMemory()
    no.a.answer = "y"
    expect(await no.a.ok("setup", "--no-memory")).not.toContain(QUESTION)
    expect(await no.a.ok("setup")).not.toContain(QUESTION)
    expect(received(no.server)).not.toContain("A fact.\n")

    expect((await no.a.run("setup", "--memory", "--no-memory")).code).toBe(1)
  })

  test("with --yes nobody is asked, so it is no", async () => {
    const { server, a } = await withMemory()
    a.answer = "y"
    expect(await a.ok("setup", "--yes")).not.toContain(QUESTION)
    expect(received(server)).not.toContain("A fact.\n")
    // Nobody has answered yet, so the next setup in a terminal asks.
    expect(await a.ok("setup")).toContain(QUESTION)
    expect(memoryIn(server)).toHaveLength(1)
  })

  test("it is not asked where there is no Claude Code", async () => {
    const a = await Machine.make(await withBag(), [".codex"])
    a.answer = "y"
    expect(await a.ok("setup")).not.toContain(QUESTION)
  })

  test("--no-memory takes back what was written", async () => {
    const { server, a, folder } = await withMemory()
    await a.ok("setup", "--yes", "--memory")
    const [path = ""] = memoryIn(server)
    const other = path.replace("MEMORY.md", "other.md")
    await server.edit({ [other]: "From elsewhere.\n" })
    await a.ok("sync")
    expect(await a.read(`${folder}/other.md`)).toBe("From elsewhere.\n")
    await a.ok("setup", "--yes", "--no-memory")
    expect(await a.read(`${folder}/other.md`)).toBeNull()
    expect(await a.read(`${folder}/MEMORY.md`)).toBe("A fact.\n")
    expect(memoryIn(server)).toHaveLength(2)
  })
})

describe("switching a part off", () => {
  test.each(PARTS)("%s: gives back exactly what was there", async (part) => {
    const server = await withBag()
    const a = await Machine.make(server, [".claude", ".codex"])
    for (const files of Object.values(OWN))
      for (const [path, text] of Object.entries(files))
        await a.write(path, text)
    const before = await a.snapshot()
    await a.ok("setup", "--yes")
    const synced = await a.snapshot()
    expect(await shows(a, part)).not.toContain(false)
    const { seq, manifest } = server.head()

    server.choosePart(part, false)
    await a.ok("sync")
    expect(await shows(a, part)).not.toContain(true)
    for (const other of PARTS)
      if (other !== part) expect(await shows(a, other)).not.toContain(false)
    // Our session hook is in the settings that the hooks of the bag were in.
    if (part !== "hooks")
      for (const [path, text] of Object.entries(OWN[part]))
        expect(await a.read(path), path).toBe(text)
    expect(await a.read(".claude/settings.json")).toContain("session-start")
    expect(await a.read(".codex/hooks.json")).toContain("session-start")
    expect(server.head()).toMatchObject({ seq, manifest })
    expect(server.partReports).toContainEqual({ part, state: "off" })

    // What is done there now is not read, and changes elsewhere stay out.
    const [path = ""] = SIGNS[part][0] ?? []
    if (part === "skills" || part === "instructions") {
      await a.write(path, PRIVATE)
      await a.ok("sync")
      expect(received(server).join()).not.toContain(PRIVATE)
      expect(await a.read(path)).toBe(PRIVATE)
      await (OWN[part][path] === undefined
        ? a.remove(".claude/skills/review")
        : a.write(path, OWN[part][path]))
    }

    server.choosePart(part, true)
    await a.ok("sync")
    expect(await a.snapshot()).toEqual(synced)
    expect(server.head()).toMatchObject({ seq, manifest })
    server.choosePart(part, false)
    await a.ok("sync")
    await a.ok("uninstall")
    expect(await a.snapshot()).toEqual(before)
  })

  test("with every part off, only the session hooks are left", async () => {
    const server = await withBag()
    const a = await Machine.setUp(server, {}, [".claude", ".codex"])
    for (const part of PARTS) await a.ok("parts", "off", part)
    expect(Object.keys(await a.snapshot()).sort()).toEqual([
      ".claude/settings.json",
      ".codex/hooks.json",
      "tool.js",
    ])
    await a.ok("uninstall")
    expect(Object.keys(await a.snapshot())).toEqual(["tool.js"])
  })

  test("a push does not read a part that was switched off elsewhere", async () => {
    const server = await withBag()
    const a = await Machine.setUp(server, {}, [".claude", ".codex"])
    server.choosePart("skills", false)
    await a.write(".claude/skills/mine/SKILL.md", skill(PRIVATE, "mine"))
    await a.ok("push")
    expect(received(server).join()).not.toContain(PRIVATE)
  })
})

describe("switching a part on from the website", () => {
  async function withOff(part: BagPart) {
    const server = await withBag()
    const a = await Machine.setUp(server, {}, [".claude", ".codex"])
    server.choosePart(part, false)
    await a.ok("sync")
    return { server, a }
  }

  test("only receives: what is here stays, until setup shows it", async () => {
    const { server, a } = await withOff("skills")
    await a.write(".claude/skills/fresh/SKILL.md", skill(PRIVATE, "fresh"))
    await a.write(".claude/skills/review/SKILL.md", skill(PRIVATE))
    server.choosePart("skills", true)
    const { seq } = server.head()
    for (let i = 0; i < 2; i++) await a.ok("hook", "background-sync")
    await a.ok("hook", "background-push")
    expect(server.head().seq).toBe(seq)
    expect(received(server).join()).not.toContain(PRIVATE)
    expect(await a.read(".claude/skills/review/SKILL.md")).toBe(skill("bag"))
    expect(await a.ok("status")).toMatch(/skills\/fresh: .*agentbag setup/)
    await a.write(".claude/skills/later/SKILL.md", skill("later", "later"))
    await a.ok("sync")
    expect(server.text("skills/later/SKILL.md")).toBeDefined()

    await a.ok("setup", "--yes")
    expect(server.text("skills/fresh/SKILL.md")).toContain(PRIVATE)
  })

  test("typing it in a terminal shows what is sent, and sends it", async () => {
    const { server, a } = await withOff("skills")
    await a.write(".claude/skills/fresh/SKILL.md", skill("mine", "fresh"))
    server.choosePart("skills", true)
    await a.ok("sync")
    expect(server.text("skills/fresh/SKILL.md")).toBeUndefined()

    // An agent or a script that runs it sees no list, so nothing is sent.
    await a.ok("parts", "on", "skills")
    expect(server.text("skills/fresh/SKILL.md")).toBeUndefined()

    a.answer = ""
    server.intercept = ({ method, path }) => {
      if (method === "PUT" && path.includes("/blobs/"))
        expect(a.output.join("\n")).toContain("skills/fresh/SKILL.md")
      return undefined
    }
    await a.ok("parts", "on", "skills")
    expect(server.text("skills/fresh/SKILL.md")).toBeDefined()
    expect(await a.read(".agents/skills/fresh/SKILL.md")).not.toBeNull()
  })

  test("typing it takes the user's instructions in as setup does", async () => {
    const server = await withBag()
    const files = { ".codex/AGENTS.md": "Codex text.\n" }
    const a = await Machine.setUp(server, files, [".claude", ".codex"])
    await a.ok("parts", "off", "instructions")
    await a.write(".claude/CLAUDE.md", "New text.\n")
    a.answer = ""
    expect(await a.ok("parts", "on", "instructions")).toContain(
      "instructions/claude.md"
    )
    expect(server.text("instructions/claude.md")).toBe("New text.\n")
    expect(await a.read(".claude/CLAUDE.md")).toContain("From the bag.")
  })

  test("a server of the user with a name that the bag has stays here", async () => {
    const server = await withBag()
    const a = await Machine.setUp(server, {}, [".codex"])
    await a.ok("parts", "off", "mcp")
    // It comes while the part is off, in a file with another name than its own.
    await server.edit({
      "mcp/docs.json": null,
      "mcp/other-name.json": FROM_BAG["mcp/docs.json"].replace("test", "new"),
    })
    await a.ok("sync")
    await a.write(
      ".codex/config.toml",
      `[mcp_servers.docs]\ncommand = "${PRIVATE}"\n`
    )
    server.choosePart("mcp", true)
    for (let i = 0; i < 3; i++) await a.ok("sync")
    expect(received(server).join()).not.toContain(PRIVATE)
  })

  test("the memory that is here is not sent, and the bag's arrives", async () => {
    const server = new FakeServer()
    const b = await Machine.make(server, [".claude"])
    const there = await project(b, "app", APP)
    await b.write(`${there}/MEMORY.md`, "From the other machine.\n")
    await b.ok("setup", "--yes", "--memory")

    const a = await Machine.make(server, [".claude"])
    const folder = await project(a, "app", APP)
    const nameless = await project(a, "nameless")
    await a.write(`${folder}/mine.md`, PRIVATE)
    await a.write(`${nameless}/mine.md`, PRIVATE)
    await a.ok("setup", "--yes")
    expect(await a.read(`${folder}/MEMORY.md`)).toBeNull()

    const laptop = [...server.machines.values()].at(-1)
    server.choosePart("memory", true, laptop)
    await a.ok("sync")
    expect(await a.read(`${folder}/MEMORY.md`)).toBe(
      "From the other machine.\n"
    )
    // It gets an address, and with it a name in the bag, only now.
    await addRemote(a, "nameless", "https://git.test/ada/nameless.git")
    for (let i = 0; i < 2; i++) await a.ok("sync")
    expect(received(server)).not.toContain(PRIVATE)
    expect(await a.ok("status")).toMatch(/mine\.md: .*agentbag setup/)

    // What Claude Code learns from now on is sent.
    await a.write(`${folder}/new.md`, "Learned later.\n")
    await a.ok("sync")
    expect(received(server)).toContain("Learned later.\n")

    // It has answered for itself, so a setup in a terminal does not ask.
    a.answer = "y"
    expect(await a.ok("setup")).not.toContain(QUESTION)
    expect(received(server)).toContain(PRIVATE)
  })
})

describe("the end of a session", () => {
  async function withMemory() {
    const server = new FakeServer()
    const a = await Machine.make(server, [".claude"])
    const folder = await project(a, "app", APP)
    await a.write(`${folder}/MEMORY.md`, "A fact.\n")
    await a.ok("setup", "--yes", "--memory")
    return { server, a, folder }
  }

  test("sends what was learned, without holding the agent up", async () => {
    const { server, a, folder } = await withMemory()
    await a.write(`${folder}/MEMORY.md`, "Two facts.\n")
    const { length } = server.requests
    expect(await a.ok("hook", "session-end")).toBe("")
    expect(server.requests).toHaveLength(length)
    expect(a.detached).toEqual([["hook", "background-push"]])

    expect(await a.ok("hook", "background-push")).toBe("")
    expect(received(server)).toContain("Two facts.\n")
  })

  test("other agents only start the push, and hand over nothing", async () => {
    const { server, a } = await withMemory()
    const { length } = server.requests
    a.input = JSON.stringify({ sessionId: "12345678-abcd", cwd: a.home })
    const files = () => fs.readdir(a.path(".agentbag"))
    const before = await files()
    expect(await a.ok("hook", "session-push")).toBe("")
    expect(a.detached).toEqual([["hook", "background-push"]])
    expect(server.requests).toHaveLength(length)
    expect(await files()).toEqual(before)
  })

  test("two that end together make one version", async () => {
    const { server, a, folder } = await withMemory()
    await a.write(`${folder}/MEMORY.md`, "Two facts.\n")
    const { seq } = server.head()
    const pushes = () => server.count("POST", /\/versions$/)
    const before = pushes()
    await Promise.all([
      a.ok("hook", "background-push"),
      a.ok("hook", "background-push"),
    ])
    expect(server.head().seq).toBe(seq + 1)
    expect(pushes()).toBe(before + 1)
  })

  test("without a connection it fails silently, and the next one sends it", async () => {
    const { server, a, folder } = await withMemory()
    await a.write(`${folder}/MEMORY.md`, "Two facts.\n")
    server.intercept = () => {
      throw new TypeError("fetch failed")
    }
    expect(await a.ok("hook", "background-push")).toBe("")
    server.intercept = () => undefined
    await a.ok("hook", "background-push")
    expect(received(server)).toContain("Two facts.\n")
  })

  test("status still says what the last sync left as it is", async () => {
    const { server, a, folder } = await withMemory()
    const [path = ""] = memoryIn(server)
    server.readOnly = true
    await a.write(`${folder}/MEMORY.md`, "Edited here.\n")
    await server.edit({ [path]: "Edited elsewhere.\n" })
    expect(await a.ok("sync")).toContain("was edited here")
    await a.ok("hook", "background-push")
    expect(await a.ok("status")).toContain("was edited here")
  })
})

describe("the parts command", () => {
  test("lists them, and status names those that are off", async () => {
    const a = await Machine.setUp(await withBag())
    await a.ok("parts", "off", "MCP servers")
    const text = await a.ok("parts")
    expect(text).toMatch(/^skills: on$/m)
    expect(text).toMatch(/^mcp: off$/m)
    expect(text).toMatch(/^memory: off$/m)
    expect(await a.ok("status")).toContain("MCP servers, Memory")
    for (const [args, message] of [
      [["on", "nothing"], "not a part of a bag"],
      [["on"], "Use:"],
      [["flip", "skills"], "Use:"],
    ] as const) {
      const { code, text } = await a.run("parts", ...args)
      expect(code).toBe(1)
      expect(text).toContain(message)
    }
  })

  test("another setup keeps the choice", async () => {
    const server = await withBag()
    const a = await Machine.setUp(server, {}, [".claude"])
    await a.ok("parts", "off", "skills")
    await a.write(".claude/skills/own/SKILL.md", skill(PRIVATE, "own"))
    const text = await a.ok("setup", "--yes")
    expect(text).toContain("Switched off here: Skills")
    expect(text).not.toContain("1 skills")
    expect(received(server).join()).not.toContain(PRIVATE)
  })
})

describe("other versions", () => {
  test("a server from before the parts still works, with memory too", async () => {
    const server = await withBag()
    server.hasPartChoice = false
    const a = await Machine.make(server, [".claude"])
    const folder = await project(a, "app", APP)
    await a.write(`${folder}/MEMORY.md`, "A fact.\n")
    await a.ok("setup", "--yes", "--memory")
    expect(memoryIn(server)).toHaveLength(1)
    expect((await a.run("parts", "off", "skills")).text).toContain(
      "cannot switch parts"
    )
    // Once it learns of the parts, the yes from before still holds.
    server.hasPartChoice = true
    await a.write(`${folder}/MEMORY.md`, "Two facts.\n")
    await a.ok("sync")
    expect(received(server)).toContain("Two facts.\n")
    expect([...server.machines.values()][0]?.partsOff).toEqual(["plugins"])
  })

  test("the consent of an older tool still holds after an update", async () => {
    const server = await withBag()
    const a = await Machine.make(server, [".claude"])
    const folder = await project(a, "app", APP)
    await a.write(`${folder}/MEMORY.md`, "A fact.\n")
    await a.ok("setup", "--yes", "--memory")
    server.choosePart("memory", false)
    const config = await a.json(".agentbag/config.json")
    delete config.partsOff
    delete config.isMemoryAsked
    await a.write(".agentbag/config.json", JSON.stringify(config))
    a.answer = "y"
    expect(await a.ok("setup")).not.toContain(QUESTION)
    expect(await a.read(`${folder}/MEMORY.md`)).toBe("A fact.\n")
    // The same yes was the answer about plugins.
    expect([...server.machines.values()][0]?.partsOff).toEqual([])
  })

  test("a part that this version does not know is passed over", async () => {
    const server = await withBag()
    const a = await Machine.setUp(server, {}, [".claude"])
    server.choosePart("commands", false)
    await a.ok("sync")
    expect(await a.read(".claude/skills/review/SKILL.md")).toBe(skill("bag"))
  })
})

describe("choices that meet something unfinished", () => {
  test("a yes to memory from an older tool does not undo the no that is typed", async () => {
    const { server, a } = await olderYes()
    await a.ok("parts", "off", "memory")
    expect([...server.machines.values()][0]?.partsOff).toEqual([
      "plugins",
      "memory",
    ])
    expect(await a.ok("parts")).toMatch(/^memory: off$/m)
    expect(received(server)).not.toContain("Two facts.\n")
  })

  test("the yes from an older tool outlasts another part that is typed", async () => {
    const { server, a } = await olderYes()
    a.answer = ""
    await a.ok("parts", "on", "skills")
    expect([...server.machines.values()][0]?.partsOff).toEqual(["plugins"])
    expect(received(server)).toContain("Two facts.\n")
  })

  /** Memory was agreed to with a tool that knew of no parts, and has news. */
  async function olderYes() {
    const server = await withBag()
    const a = await Machine.make(server, [".claude"])
    const folder = await project(a, "app", APP)
    await a.write(`${folder}/MEMORY.md`, "A fact.\n")
    await a.ok("setup", "--yes", "--memory")
    server.choosePart("memory", false)
    const {
      partsOff: _,
      isMemoryAsked: __,
      ...config
    } = await a.json(".agentbag/config.json")
    await a.write(".agentbag/config.json", JSON.stringify(config))
    await a.write(`${folder}/MEMORY.md`, "Two facts.\n")
    return { server, a }
  }

  test("a push that was cut off is not finished once its part is off", async () => {
    const server = await withBag()
    const a = await Machine.make(server, [".claude"])
    const folder = await project(a, "app", APP)
    await a.write(`${folder}/MEMORY.md`, "A fact.\n")
    await a.ok("setup", "--yes", "--memory")
    await a.write(`${folder}/MEMORY.md`, "Two facts.\n")
    server.intercept = ({ method, path }) => {
      if (method === "POST" && path.endsWith("/versions"))
        throw new TypeError("fetch failed")
      return undefined
    }
    await a.run("sync")
    expect(await a.read(".agentbag/pending-push.json")).not.toBeNull()
    server.intercept = () => undefined
    const [path = ""] = memoryIn(server)
    await a.ok("parts", "off", "memory")
    expect(server.text(path)).toBe("A fact.\n")
    expect(await a.read(".agentbag/pending-push.json")).toBeNull()
  })

  test("leaving a bag sends nothing of a part that is off on the website", async () => {
    const server = await withBag()
    const a = await Machine.setUp(server, {}, [".claude"])
    server.addBag("work")
    await a.write(".claude/skills/mine/SKILL.md", skill(PRIVATE, "mine"))
    server.choosePart("skills", false)
    await a.ok("setup", "--yes", "--bag", "work")
    expect(received(server).join()).not.toContain(PRIVATE)
  })

  test("what the bag replaces in the settings is kept in a copy", async () => {
    const server = await withBag()
    const files = { ".codex/config.toml": 'model = "one"\n' }
    const a = await Machine.setUp(server, files, [".claude", ".codex"])
    // The first copy, for uninstall, stays: the file is not as it was then.
    const synced = (await a.read(".codex/config.toml")) ?? ""
    const more = '\n[mcp_servers.more]\ncommand = "more"\n'
    await a.write(".codex/config.toml", synced + more)
    await a.ok("parts", "off", "mcp")
    const mine =
      'model = "one"\n\n[mcp_servers.docs]\ncommand = "my-own-server"\n'
    await a.write(".codex/config.toml", mine)
    server.choosePart("mcp", true)
    expect(await a.ok("sync")).toContain("a copy of yours is in")
    expect(await a.read(".codex/config.toml")).toContain("docs.test")
    expect(await copiesOf(a)).toContain(mine)
  })

  async function copiesOf(machine: Machine) {
    const folder = machine.path(".agentbag/backup")
    const names = await fs.readdir(folder, { recursive: true })
    const texts = []
    for (const name of names)
      texts.push(await machine.read(`.agentbag/backup/${name}`).catch(() => ""))
    return texts
  }

  test("setup does not send memory of a project that it could not list", async () => {
    const server = await withBag()
    const a = await Machine.make(server, [".claude"])
    const folder = await project(a, "nameless")
    await a.write(`${folder}/mine.md`, PRIVATE)
    await a.ok("setup", "--yes")
    server.choosePart("memory", true)
    await a.ok("sync")
    await a.ok("setup", "--yes")
    await addRemote(a, "nameless", APP)
    await a.ok("sync")
    expect(received(server)).not.toContain(PRIVATE)
    await a.ok("setup", "--yes")
    expect(received(server)).toContain(PRIVATE)
  })
})
