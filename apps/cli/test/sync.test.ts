import * as fs from "node:fs/promises"
import { describe, expect, test } from "vitest"
import { fake } from "../../../packages/contract/test/fake.ts"
import { FakeServer } from "./fake-server.ts"
import { Machine, skill } from "./machine.ts"

const REVIEW = ".claude/skills/review/SKILL.md"
const SHARED = ".agents/skills/review/SKILL.md"
const BAG_REVIEW = "skills/review/SKILL.md"

/** Makes a file newer than anything written before it. */
const touch = async (machine: Machine, path: string, seconds: number) => {
  const time = new Date(Date.now() + seconds * 1000)
  await fs.utimes(machine.path(path), time, time)
}

describe("two machines", () => {
  test("an edit on one reaches the other, for every agent", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    const b = await Machine.setUp(server)
    expect(await b.read(REVIEW)).toBe(skill("one"))
    expect(await b.read(SHARED)).toBe(skill("one"))

    await a.write(REVIEW, skill("two"))
    expect(await a.ok("sync")).toContain("1 sent")
    await b.ok("sync")
    for (const machine of [a, b])
      for (const path of [REVIEW, SHARED])
        expect(await machine.read(path)).toBe(skill("two"))
    const { length } = server.bag.versions
    await a.ok("sync")
    await b.ok("sync")
    expect(server.bag.versions).toHaveLength(length)
  })

  test("both edit one file offline: the later push wins, the other stays in history", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    const b = await Machine.setUp(server)
    await a.write(REVIEW, skill("from a"))
    await b.write(REVIEW, skill("from b"))
    await a.ok("sync")
    await b.ok("sync")
    expect(await b.read(REVIEW)).toBe(skill("from b"))
    expect(server.text(BAG_REVIEW)).toBe(skill("from b"))
    const [conflict] = server.head().conflicts
    expect(conflict).toMatchObject({ winner: "incoming", path: BAG_REVIEW })
    await a.ok("sync")
    expect(await a.read(REVIEW)).toBe(skill("from b"))
  })

  test("a skill deleted on one disappears on the other", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, {
      [REVIEW]: skill("one"),
      ".claude/skills/keep/SKILL.md": skill("keep", "keep"),
    })
    const b = await Machine.setUp(server)
    await a.remove(".claude/skills/review")
    await a.ok("sync")
    expect(server.isGone(BAG_REVIEW)).toBe(true)
    expect(await a.read(SHARED)).toBeNull()
    await b.ok("sync")
    expect(await b.read(REVIEW)).toBeNull()
    await expect(fs.stat(b.path(".agents/skills/review"))).rejects.toThrow()
    expect(await b.read(".claude/skills/keep/SKILL.md")).not.toBeNull()
  })

  test("an old copy on a new machine does not replace the maintained one", async () => {
    const server = new FakeServer()
    await Machine.setUp(server, { [REVIEW]: skill("maintained") })
    const b = await Machine.setUp(server, { [REVIEW]: skill("stale") })
    expect(server.text(BAG_REVIEW)).toBe(skill("maintained"))
    expect(await b.read(REVIEW)).toBe(skill("maintained"))
    expect(server.head().conflicts[0]).toMatchObject({ winner: "head" })
    // `uninstall` gives the user's own file back.
    await b.ok("uninstall")
    expect(await b.read(REVIEW)).toBe(skill("stale"))
  })
})

test("versions that change no file move the base of the next edit", async () => {
  const server = new FakeServer()
  const other = ".claude/skills/other/SKILL.md"
  const a = await Machine.setUp(server, {
    [REVIEW]: skill("one"),
    [other]: skill("one", "other"),
  })
  await a.ok("sync")
  // Versions that only record something, such as a conflict.
  await server.edit({})
  await server.edit({})
  await a.ok("sync")
  // The cleanup of the history leaves the head.
  server.bag.versions.splice(0, server.bag.versions.length - 1)
  await a.write(REVIEW, skill("two"))
  await a.remove(".claude/skills/other")
  await a.ok("sync")
  expect(server.text(BAG_REVIEW)).toBe(skill("two"))
  expect(await a.read(REVIEW)).toBe(skill("two"))
  expect(server.isGone("skills/other/SKILL.md")).toBe(true)
})

describe("deletes", () => {
  test.each([
    ["the agent's folder", ".claude"],
    ["the skills folder", ".claude/skills"],
  ])("%s removed deletes nothing", async (_, folder) => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    const before = server.head().seq
    await a.remove(folder)
    await a.ok("sync")
    expect(server.head().seq).toBe(before)
    expect(server.text(BAG_REVIEW)).toBe(skill("one"))
    expect(await a.read(SHARED)).toBe(skill("one"))
  })

  test("a folder made again deletes nothing and is filled again", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    // Kept aside, so that the new folder cannot get the number of the old one.
    await fs.rename(a.path(".claude/skills"), a.path("old-skills"))
    await fs.mkdir(a.path(".claude/skills"))
    await a.ok("sync")
    expect(server.isGone(BAG_REVIEW)).toBe(false)
    expect(await a.read(REVIEW)).toBe(skill("one"))
  })

  test("missing in one folder and edited in the other is an edit", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    await a.remove(".claude/skills/review")
    await a.write(SHARED, skill("two"))
    await a.ok("sync")
    expect(server.text(BAG_REVIEW)).toBe(skill("two"))
    expect(await a.read(REVIEW)).toBe(skill("two"))
  })

  test("an unknown root from a newer server is skipped and never deleted", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    server.extraFiles = {
      "themes/dark.json": { ...server.store("{}"), source: "own" },
      [BAG_REVIEW]: { futureKind: true },
    }
    await server.edit({ "skills/other/SKILL.md": skill("x", "other") })
    await a.ok("sync")
    expect(await a.read(REVIEW)).toBe(skill("one"))
    expect(await a.read(".claude/skills/other/SKILL.md")).not.toBeNull()
    server.requests.length = 0
    await a.ok("sync")
    expect(server.count("POST", /versions$/)).toBe(0)
  })
})

describe("local edits", () => {
  test("a pull does not overwrite or delete them", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, {
      [REVIEW]: skill("one"),
      ".claude/skills/gone/SKILL.md": skill("one", "gone"),
    })
    await a.write(REVIEW, skill("mine"))
    await a.write(".claude/skills/gone/SKILL.md", skill("mine", "gone"))
    await server.edit({
      [BAG_REVIEW]: skill("theirs"),
      "skills/gone/SKILL.md": null,
    })
    expect(await a.ok("pull")).toContain("Left as it is here")
    expect(await a.read(REVIEW)).toBe(skill("mine"))
    expect(await a.read(SHARED)).toBe(skill("theirs"))
    expect(await a.read(".claude/skills/gone/SKILL.md")).toBe(
      skill("mine", "gone")
    )
  })

  test("the same file changed in both folders: the newer wins, the other is sent first", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    const { seq } = server.head()
    await a.write(REVIEW, skill("older"))
    await a.write(SHARED, skill("newer"))
    await touch(a, SHARED, 60)
    await a.ok("sync")
    expect(server.head().seq).toBe(seq + 2)
    expect(server.text(BAG_REVIEW)).toBe(skill("newer"))
    expect(await a.read(REVIEW)).toBe(skill("newer"))
  })

  test("content pushed before a failed pull is not pushed over a newer version", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    await a.write(REVIEW, skill("two"))
    server.intercept = ({ path }) => {
      if (path.endsWith("/resolved")) throw new Error("offline")
      return undefined
    }
    expect((await a.run("sync")).code).toBe(1)
    server.intercept = () => undefined
    await server.edit({ [BAG_REVIEW]: skill("three") })
    await a.ok("sync")
    expect(server.text(BAG_REVIEW)).toBe(skill("three"))
    expect(await a.read(REVIEW)).toBe(skill("three"))
  })

  test("a revert after a failed pull is an edit too", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    await a.write(REVIEW, skill("two"))
    await a.ok("push")
    await a.write(REVIEW, skill("one"))
    await a.ok("sync")
    expect(server.text(BAG_REVIEW)).toBe(skill("one"))
    expect(await a.read(SHARED)).toBe(skill("one"))
  })

  test("files that an interrupted pull wrote are not taken for edits", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    await server.edit({ [BAG_REVIEW]: skill("two") })
    const before = await a.read(".agentbag/ledger.json")
    await a.ok("pull")
    // As if the tool had stopped after its first write.
    const ledger = JSON.parse(before ?? "")
    ledger.applying = { [BAG_REVIEW]: server.store(skill("two")) }
    await a.write(".agentbag/ledger.json", JSON.stringify(ledger))
    await a.write(SHARED, skill("one"))
    await server.edit({ [BAG_REVIEW]: skill("three") })
    await a.ok("sync")
    expect(server.text(BAG_REVIEW)).toBe(skill("three"))
    expect(await a.read(REVIEW)).toBe(skill("three"))
    expect(await a.read(SHARED)).toBe(skill("three"))
  })
})

describe("pushes", () => {
  test("an interrupted push is sent again with the same change id", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    const { seq } = server.head()
    await a.write(REVIEW, skill("two"))
    server.requests.length = 0
    // The server has done the work, but its answer never arrives.
    server.afterwards = ({ method, path }) => {
      if (method === "POST" && path.endsWith("/versions"))
        throw new Error("connection lost")
    }
    const { code, text } = await a.run("sync")
    expect(code).toBe(1)
    expect(text).toContain("Could not reach")
    server.afterwards = () => {}
    await a.ok("sync")
    const ids = server.requests
      .filter(({ method, path }) => method === "POST" && /versions$/.test(path))
      .map(({ body }) => (body as { changeId: string }).changeId)
    expect(ids.length).toBeGreaterThan(1)
    expect(new Set(ids).size).toBe(1)
    expect(server.head().seq).toBe(seq + 1)
    expect(await a.read(".agentbag/pending-push.json")).toBeNull()
  })

  test("two syncs at once do one", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    await a.write(REVIEW, skill("two"))
    const { seq } = server.head()
    server.requests.length = 0
    const results = await Promise.all([a.run("sync"), a.run("sync")])
    expect(results.map(({ code }) => code)).toEqual([0, 0])
    expect(server.head().seq).toBe(seq + 1)
    // One before the push and one of the pull.
    expect(server.count("GET", /head$/)).toBe(2)
  })

  test("a file with a key and ignored files are held back, the rest goes", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    await a.write(".claude/skills/review/notes.md", `ghp_${fake(36)}`)
    await a.write(".claude/skills/review/.env", "A=b")
    await a.write(".claude/skills/review/node_modules/x/index.js", "x")
    await a.write(".claude/skills/review/more.md", "more")
    const text = await a.ok("sync")
    expect(text).toContain(
      "skills/review/notes.md: looks like it holds a secret"
    )
    const paths = Object.keys(server.head().manifest)
    expect(paths).toContain("skills/review/more.md")
    expect(paths.filter((path) => /notes|env|node_modules/.test(path))).toEqual(
      []
    )
    expect(await a.read(".claude/skills/review/notes.md")).not.toBeNull()
    expect(await a.ok("status")).toContain("notes.md")
  })

  test("a file that only the server refuses is held back, the rest goes", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    await a.write(".claude/skills/review/bad.md", "bad")
    await a.write(".claude/skills/review/good.md", "good")
    server.intercept = ({ method, body }) =>
      method === "PUT" && Buffer.from(body as Uint8Array).toString() === "bad"
        ? Response.json(
            { error: { code: "secret_detected", message: "no" } },
            { status: 422 }
          )
        : undefined
    expect(await a.ok("sync")).toContain("skills/review/bad.md")
    expect(server.text("skills/review/good.md")).toBe("good")
    expect(server.isGone("skills/review/bad.md")).toBe(true)
  })

  test("an MCP server that only the push is refused for is held back, the rest goes", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    server.secrets.add("mcp/docs.json")
    const docs = { type: "http", url: "https://docs.test/mcp" }
    await a.write(
      ".claude.json",
      JSON.stringify({ mcpServers: { docs, more: docs } })
    )
    await a.write(REVIEW, skill("two"))
    await a.ok("sync")
    expect(server.text(BAG_REVIEW)).toBe(skill("two"))
    expect(server.text("mcp/more.json")).toBeDefined()
    expect(server.isGone("mcp/docs.json")).toBe(true)
    expect(await a.ok("status")).toContain(
      "mcp/docs.json: looks like it holds a secret"
    )
    expect(await a.read(".agentbag/pending-push.json")).toBeNull()
    expect((await a.json(".claude.json")).mcpServers.docs).toEqual(docs)
  })

  test("a path collision holds back the named paths, the rest goes", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    await server.edit({ "skills/review/Notes.md": "theirs" })
    await a.write(".claude/skills/review/notes.md", "mine")
    await a.write(".claude/skills/review/more.md", "more")
    await a.ok("sync")
    expect(server.text("skills/review/more.md")).toBe("more")
    expect(server.text("skills/review/Notes.md")).toBe("theirs")
    expect(server.isGone("skills/review/notes.md")).toBe(true)
    expect(await a.read(".claude/skills/review/notes.md")).toBe("mine")
    expect(await a.read(".agentbag/pending-push.json")).toBeNull()
    expect(await a.ok("status")).toMatch(/Not sent:\n {2}skills\/review\/notes/)
  })

  test.each([
    ["a full account", { storageFull: true }, "Not sent:"],
    ["a plan that only receives", { readOnly: true }, "Stopped:"],
    ["the limit of versions", { retryAfter: 1800 }, "Stopped:"],
  ])("%s keeps the edit here and still pulls", async (_, state, title) => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    await server.edit({ "skills/other/SKILL.md": skill("x", "other") })
    await a.write(REVIEW, skill("mine"))
    Object.assign(server, state)
    expect(await a.ok("sync")).toContain(title)
    expect(await a.ok("status")).toContain(title)
    expect(server.text(BAG_REVIEW)).toBe(skill("one"))
    expect(await a.read(REVIEW)).toBe(skill("mine"))
    expect(await a.read(".claude/skills/other/SKILL.md")).not.toBeNull()
    Object.assign(server, {
      storageFull: false,
      readOnly: false,
      retryAfter: 0,
    })
    await a.ok("sync")
    expect(server.text(BAG_REVIEW)).toBe(skill("mine"))
    expect(await a.ok("status")).not.toContain(title)
  })

  test("a machine that could only receive does not bring its old copy back", async () => {
    const server = new FakeServer()
    await server.edit({ [BAG_REVIEW]: skill("bag") })
    server.readOnly = true
    const files = { ".agents/skills/review/SKILL.md": skill("old copy") }
    const a = await Machine.setUp(server, files, [".claude", ".codex"])
    server.readOnly = false
    for (let i = 0; i < 2; i++) await a.ok("sync")
    expect(server.text(BAG_REVIEW)).toBe(skill("bag"))
    expect(await a.read(REVIEW)).toBe(skill("bag"))
    expect(await a.read(".agents/skills/review/SKILL.md")).toBe(skill("bag"))
    // Setup had shown it, so it is in the history.
    const conflicts = server.bag.versions.flatMap((each) => each.conflicts)
    expect(conflicts).toMatchObject([{ path: BAG_REVIEW, winner: "head" }])
  })

  test("a paused push says until when, and waits also for an edit taken back", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    await a.write(REVIEW, skill("two"))
    server.retryAfter = 1800
    const start = Date.now()
    await a.ok("sync")
    const [, day, time] =
      /Sending: .* until (\S+) (\S+) UTC/.exec(await a.ok("status")) ?? []
    const minutes = (Date.parse(`${day}T${time}Z`) - start) / 60_000
    expect(minutes).toBeGreaterThanOrEqual(30)
    expect(minutes).toBeLessThan(33)
    await a.write(REVIEW, skill("one"))
    await server.edit({ "skills/other/SKILL.md": skill("x", "other") })
    await a.ok("sync")
    expect(await a.read(".claude/skills/other/SKILL.md")).not.toBeNull()
    server.retryAfter = 0
    await a.ok("sync")
    expect(server.text(BAG_REVIEW)).toBe(skill("one"))
    expect(await a.read(REVIEW)).toBe(skill("one"))
  })

  test("a paused push keeps the machine on its bag", async () => {
    const server = new FakeServer()
    const work = server.addBag("work")
    await server.edit({ "skills/work/SKILL.md": skill("work", "work") }, work)
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    await a.write(REVIEW, skill("two"))
    server.retryAfter = 1800
    const { code, text } = await a.run("setup", "--yes", "--bag", "work")
    expect(code).toBe(1)
    expect(text).toContain("not been sent")
    server.retryAfter = 0
    await a.ok("sync")
    expect(server.text(BAG_REVIEW)).toBe(skill("two"))
  })

  test("a full account still sends deletes and content it has", async () => {
    const server = new FakeServer()
    const big = ".claude/skills/big/SKILL.md"
    const a = await Machine.setUp(server, {
      [REVIEW]: skill("one"),
      [big]: skill("big", "big"),
    })
    server.storageFull = true
    await a.remove(".claude/skills/big")
    await a.write(".claude/skills/review/copy.md", skill("one"))
    await a.write(".claude/skills/small/SKILL.md", skill("small", "small"))
    // Stored once, but in no version: the server refuses it with the push.
    server.store("stray")
    await a.write(".claude/skills/review/stray.md", "stray")
    await a.ok("sync")
    expect(server.isGone("skills/big/SKILL.md")).toBe(true)
    expect(server.text("skills/review/copy.md")).toBe(skill("one"))
    const status = await a.ok("status")
    for (const path of ["skills/small/SKILL.md", "skills/review/stray.md"]) {
      expect(server.isGone(path)).toBe(true)
      expect(status).toContain(`${path}: the account has no storage left`)
    }
    expect(await a.read(".claude/skills/small/SKILL.md")).not.toBeNull()
  })

  test("a removed machine syncs nothing more and says so", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    server.machines.clear()
    await a.write(REVIEW, skill("two"))
    const { code, text } = await a.run("sync")
    expect(code).toBe(1)
    expect(text).toContain("signed out. Run: agentbag login")
    expect(server.text(BAG_REVIEW)).toBe(skill("one"))
  })
})

describe("unsafe things", () => {
  test.each([
    "../evil.md",
    "/etc/evil",
    "C:/evil",
    "skills/review/../../../evil.md",
    "skills\\evil",
    "skills/con/SKILL.md",
  ])("the path %s from the server is refused", async (path) => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    const before = await a.snapshot()
    server.extraFiles = { [path]: { ...server.store("evil"), source: "own" } }
    await server.edit({ [BAG_REVIEW]: skill("two") })
    await a.ok("sync")
    const after = await a.snapshot()
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort())
    expect(await a.read(REVIEW)).toBe(skill("two"))
  })

  test("a linked skill folder is reported and not followed, either way", async () => {
    const server = new FakeServer()
    const a = await Machine.make(server)
    await a.write("elsewhere/SKILL.md", skill("linked", "linked"))
    await a.write(REVIEW, skill("one"))
    const link = a.path(".claude/skills/linked")
    await fs.symlink(a.path("elsewhere"), link, "junction")
    expect(await a.ok("setup", "--yes")).toMatch(/linked: is a link/)
    expect(server.isGone("skills/linked/SKILL.md")).toBe(true)

    await server.edit({ "skills/linked/SKILL.md": skill("bag", "linked") })
    await a.ok("sync")
    expect(await a.read("elsewhere/SKILL.md")).toBe(skill("linked", "linked"))
    expect(await a.read(".agents/skills/linked/SKILL.md")).toBe(
      skill("bag", "linked")
    )
  })

  test("a linked skills folder is not written through", async () => {
    const server = new FakeServer()
    await server.edit({ [BAG_REVIEW]: skill("one") })
    const a = await Machine.make(server, [".claude"])
    await fs.mkdir(a.path("elsewhere"))
    await fs.symlink(a.path("elsewhere"), a.path(".claude/skills"), "junction")
    await a.ok("setup", "--yes")
    expect(await fs.readdir(a.path("elsewhere"))).toEqual([])
  })

  test("a file that arrives with other content than its hash is refused", async () => {
    const server = new FakeServer()
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    await server.edit({ [BAG_REVIEW]: skill("two") })
    const entry = server.head().manifest[BAG_REVIEW]
    if (entry && "sha256" in entry)
      server.blobs.set(entry.sha256, Buffer.from("evil"))
    expect((await a.run("sync")).text).toContain("damaged")
    expect(await a.read(REVIEW)).toBe(skill("one"))
  })
})

test.skipIf(process.platform === "win32")(
  "the executable bit travels",
  async () => {
    const server = new FakeServer()
    const a = await Machine.make(server)
    await a.write(REVIEW, skill("one"))
    await a.write(".claude/skills/review/run.sh", "#!/bin/sh\n")
    await fs.chmod(a.path(".claude/skills/review/run.sh"), 0o755)
    await a.ok("setup", "--yes")
    const b = await Machine.setUp(server)
    const { mode } = await fs.stat(b.path(".claude/skills/review/run.sh"))
    expect(mode & 0o111).not.toBe(0)
  }
)

test.runIf(process.platform === "win32")(
  "Windows keeps the executable bit it received",
  async () => {
    const server = new FakeServer()
    const path = "skills/review/run.sh"
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    await server.edit({ [path]: "one" })
    const entry = server.head().manifest[path]
    if (entry && "sha256" in entry) entry.exec = true
    await a.ok("sync")
    await a.write(".claude/skills/review/run.sh", "two")
    await a.ok("sync")
    expect(server.head().manifest[path]).toMatchObject({ exec: true })
    expect(server.text(path)).toBe("two")
  }
)
