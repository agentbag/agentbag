import * as fs from "node:fs/promises"
import { describe, expect, test } from "vitest"
import { FakeServer } from "./fake-server.ts"
import { Machine, skill } from "./machine.ts"

const REVIEW = ".claude/skills/review/SKILL.md"

describe("setup", () => {
  test("shows what will sync and sends nothing without a yes", async () => {
    const server = new FakeServer()
    const a = await Machine.make(server)
    await a.write(REVIEW, skill("one"))
    const before = await a.snapshot()
    a.answer = "n"
    const { code, text } = await a.run("setup")
    expect(code).toBe(1)
    expect(text).toContain("1 skills: review")
    expect(text).toContain(".claude")
    expect(server.head().seq).toBe(0)
    expect(server.blobs.size).toBe(0)
    expect(await a.snapshot()).toEqual(before)
    a.answer = ""
    await a.ok("setup")
    expect(server.head().seq).toBe(1)
  })

  test("without a terminal it needs --yes", async () => {
    const server = new FakeServer()
    const a = await Machine.make(server)
    expect((await a.run("setup")).text).toContain("--yes")
    expect(server.head().seq).toBe(0)
  })

  test("syncs an agent that was found later only after another setup", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") }, [
      ".claude",
    ])
    await a.write(".codex/AGENTS.md", "Private.\n")
    await a.ok("sync")
    expect(await a.read(".codex/AGENTS.md")).toBe("Private.\n")
    expect(await a.ok("status")).toContain("is not synced")
    await a.ok("setup", "--yes")
    expect(server.text("instructions/codex.md")).toContain("Private.")
  })

  test("memory is sent only when asked for", async () => {
    const server = new FakeServer()
    const a = await Machine.make(server, [".claude"])
    const repo = a.path("code/app")
    await a.write(
      "code/app/.git/config",
      '[remote "origin"]\n\turl = https://git.test/ada/app.git\n'
    )
    await a.write(".claude.json", JSON.stringify({ projects: { [repo]: {} } }))
    const folder = `.claude/projects/${repo.replace(/[^a-zA-Z0-9]/g, "-")}/memory`
    await a.write(`${folder}/MEMORY.md`, "A fact.\n")
    const sent = () =>
      Object.keys(server.head().manifest).filter((p) => p.startsWith("memory/"))
    await a.ok("setup", "--yes")
    expect(sent()).toEqual([])
    await a.ok("setup", "--yes", "--memory")
    expect(sent()).toHaveLength(1)
  })

  test("another bag replaces the files of the first", async () => {
    const server = new FakeServer()
    const work = server.addBag("work")
    await server.edit({ "skills/work/SKILL.md": skill("work", "work") }, work)
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    await a.ok("setup", "--yes", "--bag", "work")
    expect(await a.read(REVIEW)).toBeNull()
    expect(await a.read(".claude/skills/work/SKILL.md")).not.toBeNull()
    expect(Object.keys(server.head(work).manifest)).toEqual([
      "skills/work/SKILL.md",
    ])
    await a.ok("setup", "--yes", "--bag", "personal")
    expect(await a.read(REVIEW)).toBe(skill("one"))
  })
})

describe("signing in", () => {
  test("waits as long as the server says and never prints the token", async () => {
    const server = new FakeServer()
    server.pollErrors = [
      { code: "authorization_pending" },
      { code: "slow_down", details: { interval: 12 } },
      { code: "authorization_pending" },
    ]
    const a = await Machine.make(server)
    const text = await a.ok("login")
    expect(text).toContain("BCDF-GHJK")
    expect(text).toContain("ada@example.com")
    expect(text).not.toContain("token-")
    expect(a.sleeps.filter((ms) => ms > 1000)).toEqual([
      5000, 5000, 12000, 12000,
    ])
    if (process.platform !== "win32") {
      const { mode } = await fs.stat(a.path(".agentbag/credential.json"))
      expect(mode & 0o777).toBe(0o600)
    }
  })

  test("a server without encryption is refused", async () => {
    const a = await Machine.make(new FakeServer())
    const { code, text } = await a.run("login", "--server", "http://bags.test")
    expect(code).toBe(1)
    expect(text).toContain("https://")
    expect(a.server.requests).toEqual([])
  })

  test("a machine stays with the server it was set up for", async () => {
    const server = new FakeServer()
    const a = await Machine.make(server)
    await a.write(REVIEW, skill("one"))
    const own = "https://bag.example.com"
    await a.ok("setup", "--yes", "--server", `${own}/`)
    expect(await a.ok("status")).toContain(`Server: ${own}`)
    expect(await a.ok("doctor")).toContain(`server ${own}`)
    await a.write(REVIEW, skill("two"))
    await a.ok("sync")
    // It is remembered without a credential too.
    await a.ok("logout")
    await a.ok("login")
    await a.ok("setup", "--yes")
    expect([...server.origins]).toEqual([own])
  })

  test("another server gets a sign-in of its own, not the old credential", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    expect(await a.ok("status")).not.toContain("Server:")
    server.origins.clear()
    const { length } = server.requests
    await a.ok("setup", "--yes", "--server", "https://bag.example.com")
    expect(server.requests[length]?.path).toBe("/device/code")
    expect([...server.origins]).toEqual(["https://bag.example.com"])
  })

  test("logout forgets the credential and keeps the files", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    await a.ok("logout")
    expect(server.machines.size).toBe(0)
    expect(await a.read(".agentbag/credential.json")).toBeNull()
    expect(await a.read(REVIEW)).toBe(skill("one"))
    expect((await a.run("sync")).text).toContain("agentbag login")
  })
})

describe("moving to another server", () => {
  const OWN = "https://bag.example.com"

  /** A machine that syncs with `old`, and another server that it never saw. */
  async function moving() {
    const [old, own] = [new FakeServer(), new FakeServer()]
    const a = await Machine.setUp(old, { [REVIEW]: skill("one") })
    a.others.set(OWN, own)
    old.requests.length = 0
    return { a, old, own }
  }

  test("a no sends nothing, also to a server that takes any bag", async () => {
    const { a, old, own } = await moving()
    own.bag.id = old.bag.id
    // An edit that the old server did not get.
    old.intercept = () => {
      throw new TypeError("fetch failed")
    }
    await a.write(REVIEW, skill("unsent"))
    await a.run("sync")
    a.answer = (question) => (question.startsWith("Start") ? "n" : "")
    const { code, text } = await a.run("setup", "--server", OWN)
    expect(code).toBe(1)
    expect(text).toContain("Nothing was sent.")

    a.answer = null
    for (const command of [
      ["hook", "background-sync"],
      ["sync"],
      ["push"],
      ["pack", "add", "x"],
      ["undo"],
    ])
      await a.run(...command)
    expect(own.blobs.size).toBe(0)
    expect(own.head().seq).toBe(0)
    const asked = own.requests.map(({ method, path }) => `${method} ${path}`)
    expect(new Set(asked)).toEqual(
      new Set([
        "POST /device/code",
        "POST /device/token",
        "GET /me",
        "GET /bags",
      ])
    )
    expect(JSON.stringify(own.requests)).not.toContain(old.bag.id)
  })

  test("a yes fills an empty bag there and leaves the old server alone", async () => {
    const { a, old, own } = await moving()
    await a.ok("setup", "--yes", "--server", OWN)
    expect(own.text("skills/review/SKILL.md")).toBe(skill("one"))
    expect(old.requests).toEqual([])
    await a.write(REVIEW, skill("two"))
    await a.ok("sync")
    expect(own.text("skills/review/SKILL.md")).toBe(skill("two"))
    await a.ok("setup", "--yes")
    expect(old.requests).toEqual([])
    expect(JSON.stringify(own.requests)).not.toContain(old.bag.id)
  })

  test("a no and then a yes ends the same way", async () => {
    const { a, own } = await moving()
    a.answer = "n"
    await a.run("setup", "--server", OWN)
    a.answer = null
    await a.ok("setup", "--yes")
    expect(own.text("skills/review/SKILL.md")).toBe(skill("one"))
  })

  test("a bag that has files there replaces those of the old one", async () => {
    const { a, own } = await moving()
    await own.edit({ "skills/work/SKILL.md": skill("work", "work") })
    await a.ok("setup", "--yes", "--server", OWN)
    expect(await a.read(REVIEW)).toBeNull()
    expect(await a.read(".claude/skills/work/SKILL.md")).not.toBeNull()
    expect(Object.keys(own.head().manifest)).toEqual(["skills/work/SKILL.md"])
  })

  test("login alone moves it too, and it needs another setup", async () => {
    const { a, own } = await moving()
    expect(await a.ok("login", "--server", OWN)).toContain("Run agentbag setup")
    expect((await a.run("sync")).text).toContain("is not set up")
    expect(own.blobs.size).toBe(0)
  })

  test("a server that did not sign it in is not remembered", async () => {
    const { a, old, own } = await moving()
    own.pollErrors = [{ code: "access_denied" }]
    for (const command of ["setup", "login"]) {
      const { code } = await a.run(command, "--server", OWN)
      expect(code).toBe(1)
      own.pollErrors = [{ code: "expired_token" }]
    }
    own.requests.length = 0
    await a.write(REVIEW, skill("two"))
    await a.ok("sync")
    expect(old.text("skills/review/SKILL.md")).toBe(skill("two"))
    await a.ok("logout")
    await a.ok("login")
    expect(own.requests).toEqual([])
  })

  test("the question names the server, unless it is ours", async () => {
    const { a } = await moving()
    a.answer = ""
    expect(await a.ok("setup")).not.toContain("https://agentbag.dev")
    const text = await a.ok("setup", "--server", OWN)
    expect(text).toContain(`Start syncing with ${OWN}? [Y/n]`)
  })
})

test("undo takes back one version after the other", async () => {
  const server = new FakeServer()
  const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
  for (const text of ["two", "three"]) {
    await a.write(REVIEW, skill(text))
    await a.ok("sync")
  }
  await a.ok("undo")
  expect(await a.read(REVIEW)).toBe(skill("two"))
  await a.ok("undo")
  expect(await a.read(REVIEW)).toBe(skill("one"))
  expect((await a.run("undo")).text).toContain("nothing to undo")
})

test("undo passes over versions with the same content, page by page", async () => {
  const server = new FakeServer()
  const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
  await a.write(REVIEW, skill("two"))
  await a.ok("sync")
  // Versions that only record something, such as a conflict.
  for (let i = 0; i < 3; i++) await server.edit({})
  server.pageSize = 1
  expect(await a.ok("undo")).toContain("as it was in version 1")
  expect(await a.read(REVIEW)).toBe(skill("one"))

  const { seq } = server.head()
  const { code, text } = await a.run("undo")
  expect(code).toBe(1)
  expect(text).toContain("nothing to undo")
  expect(server.head().seq).toBe(seq)
})

test("undo finds nothing when every version has the same content", async () => {
  const server = new FakeServer()
  const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
  await server.edit({})
  const { text } = await a.run("undo")
  expect(text).toContain("nothing to undo")
  expect(text).not.toContain("Undone")
  expect(server.count("POST", /restore$/)).toBe(0)
})

test("undo does not claim a change that the server did not make", async () => {
  const server = new FakeServer()
  const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
  await a.write(REVIEW, skill("two"))
  await a.ok("sync")
  server.intercept = ({ path }) =>
    path.endsWith("/restore")
      ? Response.json({ seq: server.head().seq, tag: "tag" })
      : undefined
  const text = await a.ok("undo")
  expect(text).toContain("Nothing changed")
  expect(text).not.toContain("Undone")
})

test("a pack is added, listed and removed", async () => {
  const server = new FakeServer()
  server.packs.push({
    slug: "review-kit",
    version: "1.0.0",
    files: { "skills/careful/SKILL.md": skill("careful", "careful") },
  })
  const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
  await a.ok("pack", "add", "review-kit")
  const file = ".claude/skills/careful/SKILL.md"
  expect(await a.read(file)).toBe(skill("careful", "careful"))
  expect(await a.ok("pack", "list")).toContain("in your bag, 1.0.0")
  await a.ok("sync")
  // The pack's files stay the pack's: none of them becomes the user's own.
  expect(server.head().manifest["skills/careful/SKILL.md"]).toBeUndefined()
  await a.ok("pack", "remove", "review-kit")
  expect(await a.read(file)).toBeNull()
})

test("status and doctor say what is going on", async () => {
  const server = new FakeServer()
  const a = await Machine.make(server)
  expect(await a.ok("status")).toContain("not set up")
  await a.write(REVIEW, skill("one"))
  await a.ok("setup", "--yes")
  await a.write(REVIEW, skill("two"))
  const { length } = server.requests
  const text = await a.ok("status")
  expect(server.requests).toHaveLength(length)
  expect(text).toMatch(/Changed here since then:\n {2}skills\/review\/SKILL.md/)
  expect(text).toContain("Version 9.9.9 is available")
  expect(await a.ok("doctor")).toContain("ada@example.com")
  await a.remove(".claude/settings.json")
  expect((await a.run("doctor")).code).toBe(1)
})

describe("session hooks", () => {
  test("the start hands the sync to a process of its own, silently", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    await a.write(REVIEW, skill("two"))
    expect(await a.ok("hook", "session-start")).toBe("")
    expect(a.detached).toEqual([["hook", "background-sync"]])
    expect(await a.ok("hook", "background-sync")).toBe("")
    expect(server.text("skills/review/SKILL.md")).toBe(skill("two"))
  })

  test("the end writes a marker, and leaves the push to a process of its own", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    const { length } = server.requests
    const before = await fs.readdir(a.path(".agentbag"))
    a.input = JSON.stringify({
      session_id: "00000000-0000-4000-8000-000000000001",
      transcript_path: a.path(".claude/projects/app/session.jsonl"),
    })
    expect(await a.ok("hook", "session-end")).toBe("")
    expect(server.requests).toHaveLength(length)
    expect(a.detached).toEqual([["hook", "background-push"]])
    expect(await fs.readdir(a.path(".agentbag"))).toHaveLength(
      before.length + 1
    )
  })

  test("they never fail and never create anything on a machine without setup", async () => {
    const a = await Machine.make(new FakeServer())
    for (const name of [
      "session-start",
      "session-end",
      "session-push",
      "background-sync",
      "background-push",
    ])
      expect(await a.ok("hook", name)).toBe("")
    expect(a.detached).toEqual([])
    expect(await fs.readdir(a.home)).not.toContain(".agentbag")
  })
})

test("wrong arguments are refused", async () => {
  const a = await Machine.make(new FakeServer())
  for (const args of [["nope"], ["sync", "--yes"], ["sync", "x"], ["--what"]])
    expect((await a.run(...args)).code).toBe(1)
})
