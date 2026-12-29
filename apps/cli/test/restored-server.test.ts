import { describe, expect, test } from "vitest"
import { FakeServer } from "./fake-server.ts"
import { Machine, skill } from "./machine.ts"

const REVIEW = ".claude/skills/review/SKILL.md"
const NEW = ".claude/skills/new/SKILL.md"
const LATER = ".claude/skills/later/SKILL.md"
const BAG_REVIEW = "skills/review/SKILL.md"
const BAG_NEW = "skills/new/SKILL.md"
const BAG_LATER = "skills/later/SKILL.md"
const WENT_BACK = "the server went back to an older version of it"

const LEDGER = ".agentbag/ledger.json"

/** Two machines at rest, and the version that the backup has. */
async function atBackup(files: Record<string, string> = {}) {
  const server = new FakeServer()
  const a = await Machine.setUp(server, { [REVIEW]: skill("one"), ...files })
  const b = await Machine.setUp(server)
  await a.ok("sync")
  return { server, a, b, backup: server.head().seq }
}

/** The bodies of the pushes since the requests were last cleared. */
const pushes = (server: FakeServer) =>
  server.requests
    .filter(({ method, path }) => method === "POST" && /versions$/.test(path))
    .map(
      ({ body }) => body as { changeId: string; changes: { path: string }[] }
    )

const sentPaths = (server: FakeServer) =>
  pushes(server).flatMap(({ changes }) => changes.map(({ path }) => path))

describe("a server that went back to a backup", () => {
  test("what was synced after it stays here and comes back", async () => {
    const { server, a, b, backup } = await atBackup()
    await a.write(NEW, skill("new", "new"))
    await a.ok("sync")
    server.goBackTo(backup)

    const text = await a.ok("sync")
    expect(text).not.toContain("removed.")
    expect(text).toContain(WENT_BACK)
    expect(await a.ok("status")).toContain(WENT_BACK)
    expect(await a.read(NEW)).toBe(skill("new", "new"))
    expect(server.text(BAG_NEW)).toBe(skill("new", "new"))
    server.requests.length = 0
    expect(await a.ok("sync")).toContain("Up to date.")
    expect(await a.ok("status")).not.toContain(WENT_BACK)
    expect(pushes(server)).toEqual([])
    await b.ok("sync")
    expect(await b.read(NEW)).toBe(skill("new", "new"))
  })

  test("another version has its number by now", async () => {
    const { server, a, b, backup } = await atBackup()
    await a.write(NEW, skill("new", "new"))
    await a.ok("sync")
    const { seq } = server.head()
    server.goBackTo(backup)
    await b.write(LATER, skill("later", "later"))
    await b.ok("sync")
    expect(server.head().seq).toBe(seq)

    expect(await a.ok("sync")).toContain(WENT_BACK)
    await b.ok("sync")
    for (const machine of [a, b]) {
      expect(await machine.read(NEW)).toBe(skill("new", "new"))
      expect(await machine.read(LATER)).toBe(skill("later", "later"))
    }
  })

  test("of a file that both have the bag's stays, the other is in the history", async () => {
    const { server, a, backup } = await atBackup()
    await a.write(REVIEW, skill("edited after the backup"))
    await a.ok("sync")
    server.goBackTo(backup)
    await a.ok("sync")
    expect(await a.read(REVIEW)).toBe(skill("one"))
    const [conflict] = server.head().conflicts
    expect(conflict).toMatchObject({ path: BAG_REVIEW, winner: "head" })
    const lost = conflict?.replaced
    const bytes = lost && "sha256" in lost && server.blobs.get(lost.sha256)
    expect(String(bytes && Buffer.from(bytes))).toBe(
      skill("edited after the backup")
    )
  })

  test("only a push is lost: the machine sends it again as an edit", async () => {
    const { server, a, b, backup } = await atBackup()
    await a.write(REVIEW, skill("two"))
    await a.write(NEW, skill("new", "new"))
    // What the end of a session does. The next start would pull.
    await a.ok("push")
    server.goBackTo(backup)
    await b.write(LATER, skill("later", "later"))
    await b.ok("sync")

    expect(await a.ok("sync")).toContain(WENT_BACK)
    expect(await a.read(REVIEW)).toBe(skill("two"))
    expect(await a.read(LATER)).toBe(skill("later", "later"))
    expect(server.text(BAG_REVIEW)).toBe(skill("two"))
    expect(server.text(BAG_NEW)).toBe(skill("new", "new"))
    expect(server.head().conflicts).toEqual([])
  })

  test("an edit that was not sent yet, and a push that was cut off", async () => {
    const { server, a, backup } = await atBackup()
    await a.write(NEW, skill("new", "new"))
    await a.ok("sync")
    await a.write(NEW, skill("newer", "new"))
    server.intercept = ({ method, path }) => {
      if (method === "POST" && path.endsWith("/versions"))
        throw new TypeError("fetch failed")
      return undefined
    }
    await a.run("push")
    server.intercept = () => undefined
    const pending = await a.json(".agentbag/pending-push.json")
    expect(pending.body.baseId).toBe(server.head().id)
    server.goBackTo(backup)
    server.requests.length = 0

    expect(await a.ok("push")).toContain(WENT_BACK)
    const ids = pushes(server).map(({ changeId }) => changeId)
    expect(ids.length).toBeGreaterThan(0)
    expect(ids).not.toContain(pending.body.changeId)
    expect(await a.read(".agentbag/pending-push.json")).toBeNull()
    expect(server.text(BAG_NEW)).toBe(skill("newer", "new"))
    await a.ok("sync")
    expect(await a.read(NEW)).toBe(skill("newer", "new"))
  })

  test.each([
    ["a new file", LATER, skill("later", "later")],
    ["an edit", REVIEW, skill("two")],
  ])("while a push of %s is on its way", async (_, path, text) => {
    const { server, a, backup } = await atBackup()
    await a.write(NEW, skill("new", "new"))
    await a.ok("sync")
    await a.write(path, text)
    server.intercept = ({ path }) => {
      if (path.endsWith("/blobs/missing")) {
        server.goBackTo(backup)
        server.intercept = () => undefined
      }
      return undefined
    }
    expect(await a.ok("sync")).toContain(WENT_BACK)
    expect(await a.read(NEW)).toBe(skill("new", "new"))
    expect(server.text(BAG_NEW)).toBe(skill("new", "new"))
    // Also the edit wins: the bag has the version that it was made on.
    expect(server.text(path.slice(".claude/".length))).toBe(text)
    expect(await a.read(path)).toBe(text)
    expect(server.bag.versions.flatMap((each) => each.conflicts)).toEqual([])
  })

  test("to a version with the same files: nothing is sent", async () => {
    const { server, a, backup } = await atBackup()
    await server.edit({})
    await a.ok("sync")
    server.goBackTo(backup)
    server.requests.length = 0
    const text = await a.ok("sync")
    expect(text).toContain("Up to date.")
    expect(text).not.toContain(WENT_BACK)
    expect(pushes(server)).toEqual([])
    await a.write(REVIEW, skill("two"))
    expect(await a.ok("sync")).toContain("1 sent")
    expect(server.head().conflicts).toEqual([])
    expect(server.text(BAG_REVIEW)).toBe(skill("two"))
  })

  test("a pull alone sends too, so nothing is left behind", async () => {
    const { server, a, backup } = await atBackup()
    await a.write(NEW, skill("new", "new"))
    await a.ok("sync")
    server.goBackTo(backup)
    expect(await a.ok("pull")).toContain("1 sent")
    expect(server.text(BAG_NEW)).toBe(skill("new", "new"))
  })

  test("a machine that may only receive deletes nothing", async () => {
    const { server, a, backup } = await atBackup()
    await server.edit({ [BAG_NEW]: skill("new", "new") })
    await a.ok("sync")
    server.goBackTo(backup)
    server.readOnly = true
    for (let i = 0; i < 2; i++) {
      await a.ok("sync")
      expect(await a.read(NEW)).toBe(skill("new", "new"))
    }
    server.readOnly = false
    await a.ok("sync")
    expect(server.text(BAG_NEW)).toBe(skill("new", "new"))
  })

  test("what both have as it was is not sent, and a hook keeps its name", async () => {
    const { server, a, b } = await atBackup()
    const hook = (name: string) =>
      JSON.stringify({ name, event: "stop", command: `echo ${name}` })
    await server.edit({
      "hooks/first.json": hook("first"),
      "hooks/second.json": hook("second"),
      "mcp/docs.json":
        '{"name":"docs","transport":"http","url":"https://docs.test/mcp"}',
      "instructions/shared.md": "Be brief.\n",
    })
    await a.ok("sync")
    await b.ok("sync")
    const backup = server.head().seq
    await a.write(NEW, skill("new", "new"))
    await a.ok("sync")
    server.goBackTo(backup)
    server.requests.length = 0
    await a.ok("sync")
    expect(sentPaths(server)).toEqual([BAG_NEW])
    await a.ok("sync")
    await b.ok("sync")
    const files = Object.keys(server.resolve(server.bag).files)
    expect(files.filter((path) => path.startsWith("hooks/"))).toEqual([
      "hooks/first.json",
      "hooks/second.json",
    ])
  })

  test("what is switched off or was never shown is still not sent", async () => {
    const { server, a } = await atBackup()
    await a.ok("parts", "off", "hooks")
    await a.ok("agents", "off", "codex")
    // The part is switched on again on the website, so nobody was asked.
    await a.ok("parts", "off", "skills")
    await a.write(".claude/skills/private/SKILL.md", skill("mine", "private"))
    server.choosePart("skills", true, [...server.machines.values()][0])
    await a.ok("sync")
    const backup = server.head().seq
    await a.write(NEW, skill("new", "new"))
    await a.ok("sync")
    const settings = JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: "command", command: "echo own" }] }] },
    })
    await a.write(".claude/settings.json", settings)
    await a.write(".codex/AGENTS.md", "Only for Codex.\n")
    server.goBackTo(backup)
    server.requests.length = 0
    expect(await a.ok("sync")).toContain(WENT_BACK)
    expect(sentPaths(server)).toEqual([BAG_NEW])
    expect(await a.read(".claude/skills/private/SKILL.md")).toBe(
      skill("mine", "private")
    )
  })

  test("uninstall still takes away exactly what the tool wrote", async () => {
    const server = new FakeServer()
    await Machine.setUp(server, { [REVIEW]: skill("one") })
    const b = await Machine.make(server)
    await b.write(REVIEW, skill("own"))
    await b.write(".claude/CLAUDE.md", "My own text.\n")
    const before = await b.snapshot()
    await b.ok("setup", "--yes")
    const backup = server.head().seq
    await server.edit({ [BAG_NEW]: skill("new", "new") })
    await b.ok("sync")
    server.goBackTo(backup)
    await b.ok("sync")
    expect(await b.read(NEW)).toBe(skill("new", "new"))
    await b.ok("uninstall")
    expect(await b.snapshot()).toEqual(before)
  })
})

const BACKUP = ".agentbag/backup"

/** The copies that this machine kept of a text. */
async function copiesOf(machine: Machine, text: string): Promise<number> {
  const copies = await machine.snapshot(machine.path(BACKUP))
  const wanted = Buffer.from(text).toString("base64")
  return Object.values(copies).filter((each) => each === wanted).length
}

describe("a pull that was cut off before the server went back", () => {
  test("what this machine had sent stays, and is an edit again", async () => {
    const { server, a, b, backup } = await atBackup()
    await a.write(NEW, skill("mine", "new"))
    await a.write(REVIEW, skill("my edit"))
    await a.ok("push")
    await b.write(LATER, skill("later", "later"))
    await b.ok("sync")
    await a.cutPull()
    server.goBackTo(backup)

    const text = await a.ok("sync")
    expect(text).toContain(WENT_BACK)
    expect(text).not.toContain("removed.")
    expect(await a.read(NEW)).toBe(skill("mine", "new"))
    expect(await a.read(REVIEW)).toBe(skill("my edit"))
    expect(await a.read(LATER)).toBe(skill("later", "later"))
    expect(server.text(BAG_NEW)).toBe(skill("mine", "new"))
    expect(server.text(BAG_REVIEW)).toBe(skill("my edit"))
    expect(server.text(BAG_LATER)).toBe(skill("later", "later"))
    expect(await a.ok("sync")).toContain("Up to date.")
  })

  test("the bag moves on before the next sync, or after it", async () => {
    for (const isBefore of [true, false]) {
      const { server, a, backup } = await atBackup()
      await a.write(NEW, skill("mine", "new"))
      await a.ok("push")
      await a.cutPull()
      server.goBackTo(backup)
      const moveOn = () =>
        server.edit({ "skills/other/SKILL.md": skill("other", "other") })
      if (isBefore) await moveOn()
      expect(await a.ok("sync")).toContain("1 sent")
      if (!isBefore) await moveOn()
      await a.ok("sync")
      expect(await a.read(NEW)).toBe(skill("mine", "new"))
      expect(server.text(BAG_NEW)).toBe(skill("mine", "new"))
    }
  })

  test("nothing was sent: what the pull wrote stays, and is told", async () => {
    const { server, a, b, backup } = await atBackup()
    await b.write(LATER, skill("later", "later"))
    await b.ok("sync")
    await a.cutPull()
    expect(await a.read(LATER)).toBe(skill("later", "later"))
    server.goBackTo(backup)

    const text = await a.ok("sync")
    expect(text).toContain(WENT_BACK)
    expect(text).not.toContain("removed.")
    expect(await a.read(LATER)).toBe(skill("later", "later"))
    expect(server.text(BAG_LATER)).toBe(skill("later", "later"))
  })
})

describe("after a recovery that only sent", () => {
  /** The end of a session finds the server gone back. The next start pulls. */
  async function recovered() {
    const all = await atBackup()
    const { server, a, backup } = all
    await a.write(NEW, skill("first", "new"))
    await a.ok("sync")
    server.goBackTo(backup)
    await a.write(NEW, skill("second", "new"))
    expect(await a.ok("push")).toContain(WENT_BACK)
    return all
  }

  test.each(["push", "sync"])("the next edit wins with a %s", async (step) => {
    const { server, a } = await recovered()
    await a.write(NEW, skill("newest", "new"))
    await a.write(REVIEW, skill("edited"))
    await a.ok(step)
    expect(server.text(BAG_NEW)).toBe(skill("newest", "new"))
    expect(server.text(BAG_REVIEW)).toBe(skill("edited"))
    await a.ok("sync")
    expect(await a.read(NEW)).toBe(skill("newest", "new"))
    expect(await a.read(REVIEW)).toBe(skill("edited"))
  })

  test("a file that was removed since is removed in the bag", async () => {
    const { server, a } = await recovered()
    for (const agent of [".claude", ".agents", ".copilot"])
      await a.remove(`${agent}/skills/review`)
    await a.ok("sync")
    expect(server.isGone(BAG_REVIEW)).toBe(true)
  })

  test("an older copy still does not win over the bag's file", async () => {
    const { server, a, b, backup } = await atBackup()
    await a.write(REVIEW, skill("lost"))
    await a.ok("sync")
    server.goBackTo(backup)
    await b.write(REVIEW, skill("from b"))
    await b.ok("sync")
    await a.ok("push")
    await a.write(REVIEW, skill("lost, and edited"))
    await a.ok("sync")
    expect(server.text(BAG_REVIEW)).toBe(skill("from b"))
    expect(await a.read(REVIEW)).toBe(skill("from b"))
  })

  test("the server goes back once more, before the first pull", async () => {
    const { server, a, backup } = await atBackup()
    await server.edit({ [BAG_LATER]: skill("later", "later") })
    const second = server.head().seq
    await a.write(NEW, skill("new", "new"))
    await a.ok("sync")
    server.goBackTo(second)
    await a.ok("push")
    server.goBackTo(backup)
    const text = await a.ok("sync")
    expect(text).toContain(WENT_BACK)
    expect(text).not.toContain("removed.")
    expect(server.text(BAG_NEW)).toBe(skill("new", "new"))
    expect(server.text(BAG_LATER)).toBe(skill("later", "later"))
  })
})

describe("the choices that the restored server has of a machine", () => {
  const rowOf = (server: FakeServer, index: number) => {
    const row = [...server.machines.values()][index]
    if (!row) throw new Error("no machine")
    return row
  }

  /** Skills and Codex are switched on again only after the backup. */
  async function switchedOnLater() {
    const all = await atBackup()
    const { server, b } = all
    await server.edit({ "instructions/shared.md": "Be brief.\n" })
    await b.ok("parts", "off", "skills")
    await b.ok("agents", "off", "codex")
    const restore = server.backUp()
    await b.ok("parts", "on", "skills")
    await b.ok("agents", "on", "codex")
    await b.write(NEW, skill("new", "new"))
    await b.ok("sync")
    expect(await b.read(".codex/AGENTS.md")).toContain("Be brief.")
    return { ...all, restore, before: await b.snapshot() }
  }

  test.each(["sync", "pull", "push"])(
    "older ones are not followed by a %s, and get the machine's",
    async (step) => {
      const { server, b, restore, before } = await switchedOnLater()
      restore()
      expect(rowOf(server, 1).partsOff).toContain("skills")
      const first = await b.ok(step)
      expect(await b.snapshot()).toEqual(before)
      expect(rowOf(server, 1)).toMatchObject({
        partsOff: ["memory", "plugins"],
        agentsOff: [],
      })
      // A push without an edit has nothing to send, and does not look.
      expect(first + (await b.ok("sync"))).toContain(WENT_BACK)
      expect(await b.snapshot()).toEqual(before)
      expect(server.text(BAG_NEW)).toBe(skill("new", "new"))

      // From here on the website is followed again.
      server.choosePart("skills", false, rowOf(server, 1))
      await b.ok("sync")
      expect(await b.read(REVIEW)).toBeNull()
      expect(server.text(BAG_REVIEW)).toBe(skill("one"))
    }
  )

  test("a sync that fails halfway does not forget that", async () => {
    const { server, b, restore, before } = await switchedOnLater()
    restore()
    server.intercept = ({ method, path }) => {
      if (method === "POST" && path.endsWith("/versions"))
        throw new TypeError("fetch failed")
      return undefined
    }
    expect((await b.run("sync")).code).toBe(1)
    server.intercept = () => undefined
    await b.ok("sync")
    expect(await b.snapshot()).toEqual(before)
    expect(rowOf(server, 1).partsOff).toEqual(["memory", "plugins"])
  })

  test("the server goes back between the choice and the push", async () => {
    const { server, b, restore, before } = await switchedOnLater()
    server.afterwards = ({ path }) => {
      if (path !== "/me") return
      server.afterwards = () => {}
      restore()
    }
    await b.ok("sync")
    await b.ok("sync")
    expect(await b.snapshot()).toEqual(before)
    expect(rowOf(server, 1).partsOff).toEqual(["memory", "plugins"])
  })

  test.each([
    ["parts", "hooks", "partsOff"],
    ["agents", "copilot", "agentsOff"],
  ] as const)(
    "a choice made here in %s goes on top",
    async (command, name, key) => {
      const { server, b, restore } = await switchedOnLater()
      restore()
      expect(await b.ok(command, "off", name)).toContain(WENT_BACK)
      expect(rowOf(server, 1)[key]).toContain(name)
      expect(rowOf(server, 1).partsOff).not.toContain("skills")
      expect(rowOf(server, 1).agentsOff).not.toContain("codex")
      expect(await b.read(NEW)).toBe(skill("new", "new"))
      expect(server.text(BAG_NEW)).toBe(skill("new", "new"))
      await b.ok("sync")
      expect(await b.ok(command)).toMatch(new RegExp(`${name}.*: off`))
    }
  )

  test("another setup keeps the machine's too", async () => {
    const { server, b, restore, before } = await switchedOnLater()
    restore()
    await b.ok("setup", "--yes")
    expect(await b.snapshot()).toEqual(before)
    expect(rowOf(server, 1).partsOff).toEqual(["memory", "plugins"])
    expect(server.text(BAG_NEW)).toBe(skill("new", "new"))
  })

  test.each([["login"], ["setup", "--yes"]])(
    "a machine that is new to the server signs in again with %s",
    async (...command) => {
      const { server, a } = await atBackup()
      const restore = server.backUp()
      const c = await Machine.make(server)
      const repo = c.path("code/app")
      const memory = `.claude/projects/${repo.replace(/[^a-zA-Z0-9]/g, "-")}/memory/MEMORY.md`
      await c.write(
        "code/app/.git/config",
        '[remote "origin"]\n\turl = https://git.test/ada/app.git\n'
      )
      await c.write(
        ".claude.json",
        JSON.stringify({ projects: { [repo]: {} } })
      )
      await c.write(memory, "Learned here.\n")
      await c.ok("setup", "--yes", "--memory")
      await c.ok("agents", "off", "codex")
      await c.write(NEW, skill("new", "new"))
      await c.ok("sync")
      const before = await c.snapshot()

      restore()
      expect((await c.run("sync")).text).toContain("login")
      // The tool keeps the credential, so it has to be asked for a new one.
      if (command[0] === "setup") await c.remove(".agentbag/credential.json")
      await c.ok(...command)
      await c.ok("sync")
      expect(await c.snapshot()).toEqual(before)
      expect(rowOf(server, 2)).toMatchObject({
        partsOff: ["plugins"],
        agentsOff: ["codex"],
      })
      const memories = Object.keys(server.head().manifest).filter((path) =>
        path.startsWith("memory/")
      )
      expect(memories).toHaveLength(1)
      await a.ok("sync")
      expect(await a.read(NEW)).toBe(skill("new", "new"))
    }
  )
})

describe("a machine that may only receive, after the server went back", () => {
  const RECEIVES = "it only receives on the current plan"
  const TOOK = "a copy of the one here is in ~/.agentbag/backup"

  async function receiver() {
    const all = await atBackup({
      ".claude.json": JSON.stringify({
        mcpServers: { docs: { type: "http", url: "https://docs.test/mcp" } },
      }),
      ".claude/CLAUDE.md": "Be brief.\n",
    })
    const { server, a, b, backup } = all
    await b.ok("sync")
    await a.write(NEW, skill("new", "new"))
    await a.write(REVIEW, skill("edited after the backup"))
    await a.write(
      ".claude.json",
      JSON.stringify({
        mcpServers: { docs: { type: "http", url: "https://docs.test/v2" } },
      })
    )
    await a.ok("sync")
    await b.ok("sync")
    server.goBackTo(backup)
    server.readOnly = true
    return all
  }

  test("says what happens there, and is not stuck", async () => {
    const { server, a, b } = await receiver()
    const text = await b.ok("sync")
    expect(text).toContain(RECEIVES)
    expect(text).not.toContain("is sent again")
    expect(text).not.toContain("was edited here")
    // The bag has another version of this one, and none of the other.
    expect(await b.read(REVIEW)).toBe(skill("one"))
    expect(text).toContain(TOOK)
    expect(await copiesOf(b, skill("edited after the backup"))).toBeGreaterThan(
      0
    )
    expect(await b.read(".claude.json")).toContain("https://docs.test/mcp")
    expect(await b.read(NEW)).toBe(skill("new", "new"))
    const again = await b.ok("sync")
    for (const each of [WENT_BACK, "was edited here", TOOK])
      expect(again).not.toContain(each)
    expect(await b.read(NEW)).toBe(skill("new", "new"))

    server.readOnly = false
    await a.ok("sync")
    await a.write(NEW, skill("newer", "new"))
    await a.ok("sync")
    server.readOnly = true
    expect(await b.ok("sync")).toContain(TOOK)
    expect(await b.read(NEW)).toBe(skill("newer", "new"))
    expect(await copiesOf(b, skill("new", "new"))).toBeGreaterThan(0)
    expect(await b.ok("sync")).toContain("Up to date.")
  })

  test("its own edits stay, as on any such machine", async () => {
    const { server, b } = await receiver()
    await b.ok("sync")
    await b.write(NEW, skill("mine", "new"))
    await server.edit({ [BAG_NEW]: skill("theirs", "new") })
    expect(await b.ok("sync")).toContain("was edited here")
    expect(await b.read(NEW)).toBe(skill("mine", "new"))
  })

  test("a part that is switched off leaves what only this machine has", async () => {
    const { server, b } = await receiver()
    server.choosePart("skills", false, [...server.machines.values()][1])
    await b.ok("sync")
    server.choosePart("skills", false, [...server.machines.values()][1])
    await b.ok("sync")
    expect(await b.read(REVIEW)).toBeNull()
    expect(await b.read(NEW)).toBe(skill("new", "new"))
  })

  test("sends what the bag still lacks once it may", async () => {
    const { server, b } = await receiver()
    await b.ok("sync")
    await b.ok("sync")
    server.readOnly = false
    await b.ok("sync")
    expect(server.text(BAG_NEW)).toBe(skill("new", "new"))
    expect(server.text(BAG_REVIEW)).toBe(skill("one"))
  })

  test("an old copy does not win over what the bag has by then", async () => {
    const { server, b } = await receiver()
    await b.ok("sync")
    await server.edit({ [BAG_NEW]: skill("theirs", "new") })
    server.readOnly = false
    await b.ok("sync")
    expect(server.text(BAG_NEW)).toBe(skill("theirs", "new"))
    expect(await b.read(NEW)).toBe(skill("theirs", "new"))
  })
})

describe("the note that the server went back", () => {
  async function wentBack() {
    const { server, a, backup } = await atBackup()
    await a.write(NEW, skill("new", "new"))
    await a.ok("sync")
    server.goBackTo(backup)
    return { server, a }
  }

  test("outlasts a sync that fails after it", async () => {
    const { server, a } = await wentBack()
    server.intercept = ({ method, path }) => {
      if (method === "POST" && path.endsWith("/versions"))
        throw new TypeError("fetch failed")
      return undefined
    }
    expect((await a.run("sync")).code).toBe(1)
    server.intercept = () => undefined
    expect(await a.ok("sync")).toContain(WENT_BACK)
    expect(await a.ok("sync")).not.toContain(WENT_BACK)
  })

  test("outlasts the syncs of the session hooks, which print nothing", async () => {
    const { a } = await wentBack()
    await a.ok("hook", "background-push")
    await a.ok("hook", "background-sync")
    await a.ok("hook", "background-sync")
    expect(await a.ok("status")).toContain(WENT_BACK)
    await a.ok("hook", "background-sync")
    expect(await a.ok("status")).not.toContain(WENT_BACK)
  })
})

describe("servers and ledgers from before the ids of versions", () => {
  test("an old ledger loads and learns the id at the next sync", async () => {
    const { server, a, backup } = await atBackup()
    const { versionId, pushedId, ...old } = await a.json(LEDGER)
    expect(versionId).toBe(server.head().id)
    expect(pushedId).toBeNull()
    await a.write(LEDGER, JSON.stringify(old))
    expect(await a.ok("sync")).toContain("Up to date.")
    expect(await a.json(LEDGER)).toMatchObject({ versionId, seq: backup })

    // Without the id, a number that is too high still says enough.
    await a.write(NEW, skill("new", "new"))
    await a.ok("sync")
    const { versionId: _, ...ledger } = await a.json(LEDGER)
    await a.write(LEDGER, JSON.stringify(ledger))
    server.goBackTo(backup)
    expect(await a.ok("sync")).toContain(WENT_BACK)
    expect(server.text(BAG_NEW)).toBe(skill("new", "new"))
  })

  test("a server that does not know the ids", async () => {
    const server = new FakeServer()
    server.hasVersionIds = false
    const a = await Machine.setUp(server, { [REVIEW]: skill("one") })
    const backup = server.head().seq
    await a.write(NEW, skill("new", "new"))
    expect(await a.ok("sync")).toContain("1 sent")
    server.goBackTo(backup)
    expect(await a.ok("sync")).toContain(WENT_BACK)
    expect(await a.read(NEW)).toBe(skill("new", "new"))
    expect(server.text(BAG_NEW)).toBe(skill("new", "new"))
  })

  test("a server that is put back to such a release", async () => {
    const { server, a } = await atBackup()
    server.hasVersionIds = false
    await a.write(REVIEW, skill("two"))
    expect(await a.ok("sync")).toContain("1 sent")
    expect(server.text(BAG_REVIEW)).toBe(skill("two"))
    server.requests.length = 0
    expect(await a.ok("sync")).toContain("Up to date.")
    expect(server.count("GET", /head$/)).toBe(1)
  })
})
