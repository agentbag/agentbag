import * as fs from "node:fs/promises"
import type { SkillUpdateAgent } from "@agentbag/contract"
import { describe, expect, test } from "vitest"
import { State, takeLock } from "../src/state.ts"
import {
  BODY,
  endSession,
  installAgents,
  type Mode,
  NEW,
  nextStart,
  OLD,
  runsOf,
} from "./fake-agent.ts"
import { FakeServer } from "./fake-server.ts"
import { Machine, skill } from "./machine.ts"

const REVIEW = "skills/review/SKILL.md"
const HERE = `.claude/${REVIEW}`
const SHARED = `.agents/${REVIEW}`
const SESSIONS = ".agentbag/sessions"

/** An account on Pro and a machine with the setting on. */
async function ready(files: Record<string, string> = { [HERE]: OLD }) {
  const server = new FakeServer()
  server.plan = "pro"
  const a = await Machine.setUp(server, files)
  await installAgents(a)
  await a.ok("skill-updates", "on")
  return { server, a }
}

async function markers(machine: Machine): Promise<string[]> {
  return fs.readdir(machine.path(SESSIONS)).catch(() => [])
}

const kinds = (server: FakeServer) =>
  server.bag.versions.map(({ kind }) => kind)

const fileOf = (name: string) => `.claude/skills/${name}/SKILL.md`
const filesOf = (...names: string[]) =>
  Object.fromEntries(names.map((name) => [fileOf(name), skill(BODY, name)]))

/** Whether a program is still there. */
function isAlive(pid: number): boolean {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

describe("when nothing runs", () => {
  test("off by default, and sessions from before it was on are forgotten", async () => {
    const server = new FakeServer()
    server.plan = "pro"
    const a = await Machine.setUp(server, { [HERE]: OLD })
    await installAgents(a)
    await endSession(a)
    expect(await markers(a)).toHaveLength(1)
    await nextStart(a)
    expect(await markers(a)).toHaveLength(0)
    expect(await a.ok("status")).toContain("Skill updates: off")

    await endSession(a)
    server.skillUpdates = { enabled: true, agents: ["codex"], dailyCap: 3 }
    await nextStart(a)
    expect(await runsOf(a)).toEqual([])
    expect(await markers(a)).toHaveLength(0)
    await endSession(a)
    await nextStart(a)
    expect(await runsOf(a)).toHaveLength(1)
  })

  test("on Free, also when the setting is stored as on", async () => {
    const { server, a } = await ready()
    server.plan = "free"
    await endSession(a)
    await nextStart(a)
    expect(await runsOf(a)).toEqual([])
    expect(await a.ok("status")).toContain("part of Pro")
    const { code, text } = await a.run("skill-updates", "on")
    expect(code).toBe(1)
    expect(text).toContain("forbidden_plan")
    expect(await a.ok("skill-updates", "off")).toContain("off")
    expect(server.skillUpdates?.enabled).toBe(false)
  })

  test("with a server from before the setting", async () => {
    const { server, a } = await ready()
    server.skillUpdates = null
    await endSession(a)
    await nextStart(a)
    expect(await runsOf(a)).toEqual([])
    expect((await a.run("skill-updates", "on")).code).toBe(1)
  })

  test("signed out, or for the agent's own session of an update", async () => {
    const { a } = await ready()
    await a.ok("logout")
    await endSession(a)
    await nextStart(a)
    expect(await markers(a)).toHaveLength(0)

    const { a: b } = await ready()
    b.env.AGENTBAG_SKILL_RUN = "1"
    await endSession(b)
    await b.ok("hook", "session-start")
    expect(await markers(b)).toHaveLength(0)
    expect(b.detached).toEqual([])
  })

  test("an agent that the setting leaves out, or that is not installed", async () => {
    const { server, a } = await ready()
    server.skillUpdates = { enabled: true, agents: ["copilot"], dailyCap: 3 }
    await endSession(a)
    await nextStart(a)
    server.skillUpdates.agents = ["codex"]
    a.env.PATH = a.path("nothing")
    await endSession(a)
    await nextStart(a)
    expect(await runsOf(a)).toEqual([])
    expect(await a.ok("status")).toMatch(/Codex: .*not found/)
  })

  test("a skill that the session did not use, or a session that cannot be read", async () => {
    const { a } = await ready({
      [HERE]: OLD,
      ".claude/skills/listed/SKILL.md": skill(BODY, "listed"),
    })
    await endSession(a, { skills: [] })
    const { path } = await endSession(a)
    await a.write(path, "not a transcript\n")
    const gone = await endSession(a, { agent: "copilot" })
    await a.remove(gone.path)
    await nextStart(a)
    expect(await runsOf(a)).toEqual([])
    expect(await markers(a)).toHaveLength(0)
  })
})

describe("the agents", () => {
  test("Claude Code runs only with an API key, and status says why", async () => {
    const { server, a } = await ready()
    await endSession(a, { agent: "claude" })
    await nextStart(a)
    expect(await runsOf(a)).toEqual([])
    const why = /Claude Code: .*plan login.*ANTHROPIC_API_KEY/
    expect(await a.ok("status")).toMatch(why)

    a.env.ANTHROPIC_API_KEY = "a key of the test"
    await endSession(a, { agent: "claude" })
    await nextStart(a)
    const [run] = await runsOf(a)
    expect(run?.args).toContain("--bare")
    expect(run?.args).toContain("--restricted")
    expect(JSON.stringify(run)).not.toContain("a key of the test")
    expect(await a.ok("status")).not.toMatch(why)
    expect(server.text(REVIEW)).toBe(NEW)
  })

  test.each<[SkillUpdateAgent, string[]]>([
    ["codex", ["exec", "--sandbox", "workspace-write", "--ignore-user-config"]],
    ["copilot", ["--deny-tool=shell", "--disallow-temp-dir", "-p"]],
  ])("%s improves a skill in a folder of its own", async (agent, args) => {
    const { server, a } = await ready()
    await endSession(a, { agent, said: "The second reading found a bug." })
    await nextStart(a)
    const [run, ...others] = await runsOf(a)
    expect(others).toEqual([])
    expect(run).toMatchObject({ agent, name: "review", isMarked: true })
    for (const arg of args) expect(run?.args).toContain(arg)
    expect(run?.cwd).toContain(".agentbag")
    expect(run?.session).toContain("The second reading found a bug.")
    expect([run?.input, ...(run?.args ?? [])].join(" ")).toContain(
      "session.txt"
    )
    expect(server.text(REVIEW)).toBe(NEW)
  })
})

describe("a good result", () => {
  test("changes the user's copy, is a version, and can be undone everywhere", async () => {
    const { server, a } = await ready()
    const b = await Machine.setUp(server)
    const before = await a.snapshot()
    await endSession(a)
    expect(await runsOf(a)).toEqual([])
    await nextStart(a)

    expect(await a.read(HERE)).toBe(NEW)
    expect(await a.read(SHARED)).toBe(NEW)
    const changed = Object.entries(await a.snapshot())
      .filter(([path, bytes]) => before[path] !== bytes)
      .map(([path]) => path)
      .filter((path) => path.includes("skills/"))
    expect(changed.sort()).toEqual([SHARED, HERE])
    expect(server.head()).toMatchObject({
      kind: "agent",
      message: "Updated review after a session",
    })
    expect(await fs.readdir(a.path(".agentbag"))).not.toContain("skill-run")

    const told =
      "Updated review after your last session. Undo: agentbag skill-updates undo"
    const status = await a.ok("status")
    expect(status).toContain(told)
    expect(status).toContain("1 of 3 agent starts today")
    expect(await a.ok("status")).not.toContain(told)

    await b.ok("sync")
    expect(await b.read(HERE)).toBe(NEW)
    await a.ok("undo")
    expect(await a.read(HERE)).toBe(OLD)
    await b.ok("sync")
    expect(await b.read(HERE)).toBe(OLD)
  })

  test("nothing to learn writes nothing", async () => {
    const { server, a } = await ready()
    a.env.FAKE_AGENT = "nothing"
    await endSession(a)
    const { seq } = server.head()
    await nextStart(a)
    expect(await runsOf(a)).toHaveLength(1)
    expect(server.head().seq).toBe(seq)
    expect(await a.ok("status")).toContain("nothing to change")
  })

  test("two skills of a session at most, the oldest session first", async () => {
    const names = ["one", "two", "three"]
    const { server, a } = await ready(filesOf(...names))
    await endSession(a, { skills: names })
    await endSession(a, { skills: ["three"] })
    await nextStart(a)
    expect((await runsOf(a)).map(({ name }) => name)).toEqual(["one", "two"])
    expect(await markers(a)).toHaveLength(1)
    await nextStart(a)
    expect((await runsOf(a)).map(({ name }) => name)).toEqual(names)
    expect(kinds(server).filter((kind) => kind === "agent")).toHaveLength(3)
  })

  test("an edit made while the agent worked wins", async () => {
    const { server, a } = await ready()
    await endSession(a)
    const mine = skill(`${BODY}Mine.\n`)
    await a.write("programs/edit.txt", mine)
    const program = (await a.read("programs/agent.mjs")) ?? ""
    const edit = `fs.copyFileSync(join(import.meta.dirname, "edit.txt"), ${JSON.stringify(a.path(HERE))})`
    await a.write("programs/agent.mjs", `${program}\n${edit}\n`)
    await nextStart(a)
    expect(await a.read(HERE)).toBe(mine)
    expect(server.text(REVIEW)).toBe(mine)
    expect(kinds(server)).not.toContain("agent")
  })
})

describe("the daily cap", () => {
  test("counts the runs of a day on this machine", async () => {
    const { server, a } = await ready()
    a.env.FAKE_AGENT = "nothing"
    server.skillUpdates = { enabled: true, agents: ["codex"], dailyCap: 2 }
    for (let i = 0; i < 3; i++) {
      await endSession(a)
      await nextStart(a)
    }
    expect(await runsOf(a)).toHaveLength(2)
    expect(await a.ok("status")).toContain("2 of 2 agent starts today")
    a.days = 1
    await nextStart(a)
    expect(await runsOf(a)).toHaveLength(3)
  })

  test("counts every start, so a cap of 1 starts one agent", async () => {
    const { server, a } = await ready(filesOf("one", "two"))
    server.skillUpdates = { enabled: true, agents: ["codex"], dailyCap: 1 }
    await endSession(a, { skills: ["one", "two"] })
    await nextStart(a)
    expect(await runsOf(a)).toHaveLength(1)
    expect(await a.ok("status")).toContain("1 of 1 agent starts today")

    server.skillUpdates.dailyCap = 3
    await endSession(a, { skills: ["one", "two"] })
    await nextStart(a)
    expect(await runsOf(a)).toHaveLength(3)
    expect(await a.ok("status")).toContain("3 of 3 agent starts today")
  })

  test("a start is counted also while another command writes", async () => {
    const { a } = await ready()
    const state = new State(a.path(".agentbag"))
    const lock = await takeLock(state.folder)
    if (!lock) throw new Error("no lock")
    const known = await state.skillUpdates()
    await a.write(
      ".agentbag/skill-updates.json",
      JSON.stringify({ ...known, starts: { day: "2000-01-01", count: 1 } })
    )
    a.env.FAKE_AGENT = "nothing"
    // Written down before, so that the start needs no lock until it counts.
    await lock.release()
    await endSession(a)
    a.detached = []
    await a.ok("hook", "background-sync")
    const busy = await takeLock(state.folder)
    const run = a.ok("hook", "skill-updates")
    await new Promise((done) => setTimeout(done, 300))
    expect(await runsOf(a)).toEqual([])
    await busy?.release()
    await run
    expect(await runsOf(a)).toHaveLength(1)
    expect(await a.ok("status")).toContain("1 of 3 agent starts today")
  })
})

describe("a no while an agent works", () => {
  type No = [string, (a: Machine, server: FakeServer) => Promise<unknown>]
  const answers: No[] = [
    ["uninstall", (a) => a.ok("uninstall")],
    ["logout", (a) => a.ok("logout")],
    ["skill-updates off", (a) => a.ok("skill-updates", "off")],
    [
      "off on the website",
      async (_, server) => {
        if (server.skillUpdates) server.skillUpdates.enabled = false
      },
    ],
    [
      "the agent left out on the website",
      async (_, server) => {
        if (server.skillUpdates) server.skillUpdates.agents = ["copilot"]
      },
    ],
  ]

  test.each(answers)("%s stops it and starts no other", async (name, say) => {
    const { server, a } = await ready(filesOf("one", "two"))
    a.env.FAKE_AGENT = "hang"
    a.agentTimeoutMs = 10_000
    await endSession(a, { skills: ["one", "two"] })
    const start = Date.now()
    const run = nextStart(a)
    await expect
      .poll(() => a.read("programs/child.pid"), { timeout: 10_000 })
      .toBeTruthy()
    await say(a, server)
    await run
    expect(Date.now() - start).toBeLessThan(9_000)

    const pid = Number(await a.read("programs/child.pid"))
    await expect.poll(() => isAlive(pid)).toBe(false)
    expect(await runsOf(a)).toHaveLength(1)
    expect(kinds(server)).not.toContain("agent")
    const left = await fs.readdir(a.path(".agentbag")).catch(() => null)
    if (name === "uninstall") expect(left).toBeNull()
    else expect(left).not.toContain("skill-run")
  })

  test("off on the website just before the push: nothing is sent", async () => {
    const { server, a } = await ready()
    await endSession(a)
    server.intercept = async ({ path }) => {
      // The sync that comes before the push.
      if (path.endsWith("/head") && (await runsOf(a)).length > 0)
        if (server.skillUpdates) server.skillUpdates.enabled = false
      return undefined
    }
    await nextStart(a)
    expect(await runsOf(a)).toHaveLength(1)
    const pushes = server.requests.filter(
      ({ body }) => (body as { kind?: string } | undefined)?.kind === "agent"
    )
    expect(pushes).toEqual([])
    expect(await a.read(HERE)).toBe(OLD)
  })
})

describe("skill-updates undo", () => {
  const improved = (name: string) =>
    skill(BODY.replace("first", "first, twice"), name)

  test("takes back every update of the notice and nothing else", async () => {
    const { server, a } = await ready(filesOf("one", "two", "mine"))
    await endSession(a, { skills: ["one", "two"] })
    await nextStart(a)
    expect(kinds(server).filter((kind) => kind === "agent")).toHaveLength(2)
    const mine = skill(`${BODY}Mine.\n`, "mine")
    await a.write(fileOf("mine"), mine)
    expect(await a.ok("sync")).toContain("Updated one, two after")

    const { seq } = server.head()
    expect(await a.ok("skill-updates", "undo")).toMatch(/one, two/)
    expect(server.head()).toMatchObject({ seq: seq + 1, kind: "sync" })
    expect(await a.read(fileOf("one"))).toBe(skill(BODY, "one"))
    expect(await a.read(fileOf("two"))).toBe(skill(BODY, "two"))
    expect(await a.read(fileOf("mine"))).toBe(mine)
    expect((await a.run("skill-updates", "undo")).text).toContain("no update")
  })

  test.each(["here", "elsewhere"])(
    "leaves a skill alone that was changed %s since",
    async (where) => {
      const { server, a } = await ready(filesOf("one", "two"))
      await endSession(a, { skills: ["one", "two"] })
      await nextStart(a)
      const mine = `${improved("one")}Mine.\n`
      if (where === "here") await a.write(fileOf("one"), mine)
      else await server.edit({ "skills/one/SKILL.md": mine })
      const text = await a.ok("skill-updates", "undo")
      expect(text).toMatch(/Left as it is: one.*History/)
      expect(await a.read(fileOf("one"))).toBe(mine)
      expect(server.text("skills/one/SKILL.md")).toBe(mine)
      expect(await a.read(fileOf("two"))).toBe(skill(BODY, "two"))
    }
  )

  test("a skill that was updated twice goes back to before both", async () => {
    const { a } = await ready()
    for (let i = 0; i < 2; i++) {
      await endSession(a)
      await nextStart(a)
    }
    expect(await a.read(HERE)).toContain("first, twice, twice")
    await a.ok("skill-updates", "undo")
    expect(await a.read(HERE)).toBe(OLD)
  })

  test("a file that the update added goes again", async () => {
    const { server, a } = await ready()
    a.env.FAKE_AGENT = "note"
    await endSession(a)
    await nextStart(a)
    const note = ".claude/skills/review/note.md"
    expect(await a.read(note)).toBe("A note.\n")
    await a.ok("skill-updates", "undo")
    expect(await a.read(note)).toBeNull()
    expect(server.isGone("skills/review/note.md")).toBe(true)
  })

  test("a new notice does not name what was told before", async () => {
    const { a } = await ready(filesOf("one", "two"))
    await endSession(a, { skills: ["one"] })
    await nextStart(a)
    await a.ok("status")
    await endSession(a, { skills: ["two"] })
    await nextStart(a)
    expect(await a.ok("skill-updates", "undo")).not.toContain("one")
    expect(await a.read(fileOf("one"))).toBe(improved("one"))
    expect(await a.read(fileOf("two"))).toBe(skill(BODY, "two"))
  })
})

describe("the start of a session", () => {
  test("does not wait for the agent: its work begins on its own", async () => {
    const { a } = await ready()
    await endSession(a)
    a.env.FAKE_AGENT = "hang"
    a.detached = []
    await a.ok("hook", "background-sync")
    expect(await runsOf(a)).toEqual([])
    expect(a.detached).toEqual([["hook", "skill-updates"]])
  })

  test("starts nothing more without an update to do", async () => {
    const { a } = await ready()
    a.detached = []
    await a.ok("hook", "background-sync")
    expect(a.detached).toEqual([])
  })
})

describe("where the excerpt goes", () => {
  const CONFIG = ".codex/config.toml"
  const table = '[model_providers.proxy]\nbase_url = "https://proxy.test/v1"\n'

  test.each<[string, string]>([
    ["at the top", `model_provider = "proxy"\n${table}`],
    [
      "in the active profile",
      `profile = "work"\n[profiles.work]\nmodel_provider = "proxy"\n${table}`,
    ],
    ["for the default one", 'openai_base_url = "https://proxy.test/v1"\n'],
    [
      "as a table of the default one",
      '[model_providers.openai]\nbase_url = "https://proxy.test/v1"\n',
    ],
    ["in a file that cannot be read", 'model_provider = "proxy\n'],
  ])("Codex does not run with another provider %s", async (_, config) => {
    const { a } = await ready()
    await a.write(CONFIG, config)
    await endSession(a)
    await nextStart(a)
    expect(await runsOf(a)).toEqual([])
    expect(await a.ok("status")).toMatch(/Codex: .*config\.toml/)
  })

  test.each<[string, string]>([
    ["none", 'model = "gpt"\n'],
    ["the default by name", 'model_provider = "openai"\n'],
    [
      "others that are not in use",
      `${table}[profiles.work]\nmodel_provider = "proxy"\n`,
    ],
  ])("Codex runs with %s", async (_, config) => {
    const { a } = await ready()
    await a.write(CONFIG, config)
    await endSession(a)
    await nextStart(a)
    expect(await runsOf(a)).toHaveLength(1)
  })

  test("a session on another provider is left out", async () => {
    const { a } = await ready()
    const { path } = await endSession(a)
    const text = (await a.read(path)) ?? ""
    await a.write(path, text.replace('"id":"x"', '"model_provider":"proxy"'))
    await nextStart(a)
    expect(await runsOf(a)).toEqual([])
  })

  test("is said when it is turned on", async () => {
    const { a } = await ready()
    const text = await a.ok("skill-updates", "on")
    expect(text).toMatch(/Codex.* OpenAI.*Codex login/)
    expect(text).toMatch(/Copilot CLI.* GitHub.*Copilot login/)
    expect(text).toMatch(/Claude Code.* Anthropic.*API key/)
  })
})

describe("the guard", () => {
  test.each<[Mode, RegExp]>([
    ["fail", /ended with an error/],
    ["outside", /outside/],
    ["beside", /outside/],
    ["script", /check\.sh/],
    ["hooks", /hooks\.json/],
    ["instructions", /AGENTS\.md/],
    ["grow", /grew/],
    ["secret", /secret/],
    ["rename", /front matter/],
    ["describe", /description/],
    ["tools", /front matter/],
    ["command", /command/],
    ["remove", /notes\.md/],
    ["gut", /no text/],
    ["text", /requirements\.txt/],
    ["link", /web address/],
  ])("discards a result: %s", async (mode, why) => {
    const { server, a } = await ready({
      [HERE]: OLD,
      ".claude/skills/review/notes.md": "Notes.\n",
    })
    const { seq } = server.head()
    const before = await a.snapshot()
    a.env.FAKE_AGENT = mode
    await endSession(a)
    await nextStart(a)
    expect(await runsOf(a)).toHaveLength(1)
    expect(server.head().seq).toBe(seq)
    const after = await a.snapshot()
    for (const [path, bytes] of Object.entries(before))
      expect(after[path], path).toBe(bytes)
    expect(await a.ok("status")).toMatch(why)
  })

  test("an agent that hangs is stopped with what it started", async () => {
    const { server, a } = await ready()
    a.env.FAKE_AGENT = "hang"
    a.agentTimeoutMs = 3_000
    const { seq } = server.head()
    await endSession(a)
    await nextStart(a)
    expect(await a.read(HERE)).toBe(OLD)
    expect(server.head().seq).toBe(seq)
    expect(await a.ok("status")).toContain("took too long")
    const pid = Number(await a.read("programs/child.pid"))
    expect(pid).toBeGreaterThan(0)
    await expect.poll(() => isAlive(pid)).toBe(false)
  })
})

describe("packs", () => {
  test("a pack's skill is a candidate only once the user has changed it", async () => {
    const server = new FakeServer()
    server.plan = "pro"
    server.packs.push({
      slug: "quality",
      version: "1.0.0",
      files: { [REVIEW]: OLD, "skills/review/notes.md": "Notes.\n" },
    })
    const a = await Machine.setUp(server)
    await installAgents(a)
    await a.ok("skill-updates", "on")
    await a.ok("pack", "add", "quality")
    await endSession(a)
    await nextStart(a)
    expect(await runsOf(a)).toEqual([])
    expect(kinds(server)).not.toContain("agent")

    const mine = OLD.replace("with care", "slowly")
    await a.write(HERE, mine)
    await a.ok("sync")
    await endSession(a)
    await nextStart(a)
    expect(await runsOf(a)).toHaveLength(1)
    expect(server.head().kind).toBe("agent")
    expect(Object.keys(server.head().manifest)).toEqual([REVIEW])
    expect(server.packs[0]?.files[REVIEW]).toBe(OLD)
    expect(await a.read(HERE)).toBe(mine.replace("first", "first, twice"))
  })
})

describe("the excerpt", () => {
  const token = `ghp_${"a1B2c3D4e5F6".repeat(3)}`
  // In parts, so this file does not look like one with secrets.
  const words = "q7Zp2Lx9Vb4Nc8Rt5Wy1Ks6"
  const key = [
    ["-----BEGIN", "PRIVATE KEY-----"].join(" "),
    ...Array(4).fill(
      "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7".repeat(1)
    ),
    "-----END PRIVATE KEY-----",
  ].join("\n")

  test("has no secret that the scanner finds", async () => {
    const { a } = await ready()
    // So many control characters make the scanner take text for a binary file.
    const coloured = `${"\u001b[0m\u0007".repeat(200)}${token}`
    const password = `API_KEY="${words}"`
    const said = ["before", token, key, coloured, password, "after"].join("\n")
    await endSession(a, { said })
    await nextStart(a)
    const [run] = await runsOf(a)
    expect(run?.session).toContain("before")
    expect(run?.session).toContain("looked like a secret")
    for (const part of [token, "MIIEvQIBADANBg", words])
      expect(run?.session).not.toContain(part)
  })

  test("is 200 KB at most", async () => {
    const { a } = await ready()
    const id = await endSession(a)
    const line = JSON.stringify({
      type: "response_item",
      payload: { type: "function_call_output", output: "word ".repeat(600) },
    })
    const start = (await a.read(id.path)) ?? ""
    await a.write(id.path, [start, ...Array(200).fill(line)].join("\n"))
    await nextStart(a)
    const [run] = await runsOf(a)
    const size = Buffer.byteLength(run?.session ?? "")
    expect(size).toBeGreaterThan(100_000)
    expect(size).toBeLessThanOrEqual(200 * 1024)
  })
})

describe("the end of a session", () => {
  test("writes a marker and nothing else", async () => {
    const { server, a } = await ready()
    const { length } = server.requests
    const { id, path } = await endSession(a, { agent: "copilot" })
    expect(server.requests).toHaveLength(length)
    expect(await a.json(`${SESSIONS}/${id}.json`)).toEqual({
      id,
      agent: "copilot",
      cwd: a.path("app"),
      transcript: a.path(path),
      at: expect.any(String),
    })
  })

  test("a payload that names no session of an agent is ignored", async () => {
    const { a } = await ready()
    const id = "00000000-0000-4000-8000-000000000000"
    for (const input of [
      "",
      "no JSON",
      "{}",
      JSON.stringify({ session_id: id, transcript_path: null }),
      JSON.stringify({ session_id: id, transcript_path: a.path("x.jsonl") }),
      JSON.stringify({ sessionId: "../../escape" }),
    ]) {
      a.input = input
      expect(await a.ok("hook", "session-end")).toBe("")
    }
    expect(await markers(a)).toEqual([])
  })

  test("markers go after 7 days", async () => {
    const { a } = await ready()
    await endSession(a)
    a.days = 8
    const { id } = await endSession(a)
    expect(await markers(a)).toEqual([`${id}.json`])
  })
})

describe("the commands", () => {
  test("skill-updates changes the setting and shows it", async () => {
    const { server, a } = await ready()
    expect(server.skillUpdates?.enabled).toBe(true)
    expect(await a.ok("skill-updates", "status")).toMatch(/Skill updates: on/)
    expect(await a.ok("skill-updates", "off")).toContain("off")
    expect(server.skillUpdates?.enabled).toBe(false)
    await endSession(a)
    await nextStart(a)
    expect(await runsOf(a)).toEqual([])
    expect((await a.run("skill-updates", "maybe")).code).toBe(1)
  })

  test("doctor looks for the program of each agent", async () => {
    const { a } = await ready()
    expect(await a.ok("doctor")).toMatch(/Codex can improve skills/)
    await fs.rm(a.path("programs/codex"))
    await fs.rm(a.path("programs/codex.cmd"))
    expect(await a.ok("doctor")).toMatch(/note .*codex.*not found/)
  })

  test("uninstall removes the markers, also when something is left", async () => {
    const { a } = await ready()
    await endSession(a)
    await a.ok("uninstall")
    expect(await markers(a)).toEqual([])
    expect(await a.read(".agentbag/skill-updates.json")).toBeNull()
    await endSession(a)
    await nextStart(a)
    expect(await markers(a)).toEqual([])
    expect(await runsOf(a)).toEqual([])
  })

  test("a refused version never holds up the user's own edits", async () => {
    const { server, a } = await ready()
    await endSession(a)
    server.intercept = ({ body }) => {
      const isAgent = (body as { kind?: string } | undefined)?.kind === "agent"
      server.retryAfter = isAgent ? 3600 : 0
      return undefined
    }
    await nextStart(a)
    expect(await a.read(HERE)).toBe(OLD)
    expect(await a.read(".agentbag/pending-push.json")).toBeNull()
    const mine = skill(`${BODY}Mine.\n`)
    await a.write(HERE, mine)
    await a.ok("sync")
    expect(server.text(REVIEW)).toBe(mine)
  })
})
