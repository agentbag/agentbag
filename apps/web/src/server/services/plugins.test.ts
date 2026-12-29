import { randomUUID } from "node:crypto"
import { canonicalJson, type PluginInput, pluginPath } from "@agentbag/contract"
import { afterAll, describe, expect, test } from "vitest"
import { client } from "../db"
import { checkPack } from "../packs/source"
import { call, newAccount, newTool, sha256 } from "../testing"
import * as bagEdits from "./bagEdits"
import * as bagView from "./bagView"

afterAll(() => client.end())

const plugin: PluginInput = {
  name: "formatter",
  marketplace: "acme-tools",
  source: { type: "github", repo: "acme/tools" },
  agents: ["claude", "codex"],
  enabled: true,
}
const PATH = pluginPath(plugin)
const text = canonicalJson(plugin)
const error = async (response: Response) => ({
  status: response.status,
  ...((await response.json()) as { error: { code: string; paths?: string[] } })
    .error,
})

const website = (accountId: string, bagId: string, seenSeq: number) => ({
  accountId,
  bagId,
  changeId: randomUUID(),
  seenSeq,
})

describe("a machine", () => {
  test("sends a plugin, and another one receives it", async () => {
    const { account, tool } = await newTool()
    await tool.push({ [PATH]: text }, 0)
    expect(await tool.pull()).toEqual({ [PATH]: text })
    const screen = await bagView.screen(account.id)
    expect(screen?.groups).toMatchObject([
      {
        kind: "plugins",
        items: [
          {
            id: PATH,
            title: "formatter@acme-tools",
            code: "https://github.com/acme/tools",
            facts: ["On", "Claude Code, Codex"],
          },
        ],
      },
    ])
  })

  test.each([
    ["a folder", { type: "directory", path: "/home/ada/tools" }],
    ["a login", { type: "git", url: "https://ada:pw@git.example.com/a.git" }],
    ["headers", { ...plugin.source, headers: { "X-Key": "abc" } }],
    ["a home network", { type: "git", url: "https://git.home.lan/a/b" }],
  ])("cannot put %s into the bag", async (_, source) => {
    const { tool } = await newTool()
    const wrong = JSON.stringify({ ...plugin, source })
    expect((await tool.upload(wrong)).status).toBe(204)
    const refused = await tool.send(tool.changes({ [PATH]: wrong }), 0)
    expect(await error(refused)).toMatchObject({
      code: "secret_detected",
      details: { paths: [PATH] },
    })
    expect(await tool.versions()).toEqual([])
  })

  test("cannot send a plugin under another name, or none at all", async () => {
    const { tool } = await newTool()
    const elsewhere = "plugins/formatter-00000000.json"
    for (const [path, content] of [
      [elsewhere, text],
      [PATH, "not json"],
      [PATH, canonicalJson({ ...plugin, name: "other" })],
    ] as const) {
      expect((await tool.upload(content)).status).toBe(204)
      const refused = await tool.send(tool.changes({ [path]: content }), 0)
      expect(await error(refused)).toMatchObject({ code: "validation" })
    }
    // What a later tool wrote beside the known fields is no reason.
    const later = canonicalJson({ ...plugin, note: "x", agents: ["later"] })
    await tool.push({ [PATH]: later }, 0)
  })

  test("a guest and another account see and change nothing", async () => {
    const { tool } = await newTool()
    await tool.push({ [PATH]: text }, 0)
    const { tool: stranger } = await newTool()
    const mallory = stranger.on(tool.bagId)
    const removal = {
      changeId: randomUUID(),
      baseSeq: 1,
      changes: [{ path: PATH, op: "delete" }],
    }
    const at = `/bags/${tool.bagId}`
    expect((await call("GET", `${at}/resolved`)).status).toBe(401)
    expect(
      (await call("POST", `${at}/versions`, { body: removal })).status
    ).toBe(401)
    expect((await mallory.call("GET", "/resolved")).status).toBe(404)
    expect((await mallory.call("POST", "/versions", removal)).status).toBe(404)
    const hashes = { sha256: [sha256(text)] }
    expect((await mallory.call("POST", "/blobs/fetch", hashes)).status).toBe(
      404
    )
    expect(await tool.pull()).toEqual({ [PATH]: text })
  })
})

describe("the website", () => {
  test("adds, switches, changes and removes one, each a version", async () => {
    const { account, tool } = await newTool()
    const at = (seq: number) => website(account.id, tool.bagId, seq)
    const add = { path: PATH, text: JSON.stringify(plugin), base: null }
    await bagEdits.write(at(0), add)
    expect(await tool.pull()).toEqual({ [PATH]: text })
    await expect(bagEdits.write(at(1), add)).rejects.toThrow("already")

    await bagEdits.switchPlugin(at(1), { path: PATH, on: false })
    const off = canonicalJson({ ...plugin, enabled: false })
    expect(await tool.pull()).toEqual({ [PATH]: off })
    const wider = canonicalJson({ ...plugin, agents: ["claude", "droid"] })
    await bagEdits.write(at(2), {
      ...{ path: PATH, text: wider, base: sha256(off) },
    })
    await bagEdits.removeItem(at(3), PATH)
    expect(await tool.pull()).toEqual({})
    expect((await tool.versions()).map(({ message }) => message)).toEqual([
      "Removed the plugin formatter@acme-tools",
      "Edited the plugin formatter@acme-tools",
      "Switched off the plugin formatter@acme-tools",
      "Added the plugin formatter@acme-tools",
    ])
    await tool.restore(1)
    expect(await tool.pull()).toEqual({ [PATH]: text })
  })

  test("refuses what no agent could take, and what is not public", async () => {
    const { account, tool } = await newTool()
    const add = async (made: object, path = PATH) =>
      bagEdits.write(website(account.id, tool.bagId, 0), {
        ...{ path, text: JSON.stringify(made), base: null },
      })
    const local = { type: "directory", path: "/home/ada" }
    await expect(add({ ...plugin, source: local })).rejects.toThrow("public")
    await expect(add({ ...plugin, agents: ["opencode"] })).rejects.toThrow(
      "agents"
    )
    await expect(add({ ...plugin, agents: [] })).rejects.toThrow("agents")
    await expect(add({ ...plugin, name: "other" })).rejects.toThrow("name")
    expect(await tool.versions()).toEqual([])
  })

  test("lets nobody else change one", async () => {
    const { tool } = await newTool()
    await tool.push({ [PATH]: text }, 0)
    const mallory = website((await newAccount()).id, tool.bagId, 1)
    const change = { path: PATH, on: false }
    await expect(bagEdits.switchPlugin(mallory, change)).rejects.toThrow()
    await expect(bagEdits.removeItem(mallory, PATH)).rejects.toThrow()
    expect(await tool.pull()).toEqual({ [PATH]: text })
  })
})

test("a pack brings no plugins", () => {
  const about = {
    ...{ slug: "p", name: "P", summary: "S", tier: "free" },
    ...{ agents: ["claude"], version: "1.0.0", changelog: { "1.0.0": "New" } },
  }
  const files = new Map([
    ["pack.json", Buffer.from(JSON.stringify(about))],
    [PATH, Buffer.from(text)],
  ])
  expect(() => checkPack("p", files)).toThrow("does not belong in a pack")
})
