// biome-ignore-all lint/suspicious/noTemplateCurlyInString: placeholders of the bag
import { randomUUID } from "node:crypto"
import { createServer, type IncomingMessage } from "node:http"
import type { AddressInfo } from "node:net"
import { eq } from "drizzle-orm"
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest"
import { client, db } from "../db"
import { mcpCatalog, mcpCatalogCopy } from "../db/schema"
import { settings } from "../settings"
import { newAccount, newTool } from "../testing"
import * as bagEdits from "./bagEdits"
import {
  catalogState,
  copyCatalog,
  find,
  isCatalogMissing,
  keepNewest,
  search,
} from "./mcpCatalog"
import * as mcpCatalogView from "./mcpCatalogView"

/** What the registry answers next: pages of entries, or a failure. */
let pages: unknown[][] = []
let failures = 0
let failFrom = Number.POSITIVE_INFINITY
let requests: URL[] = []

const registry = createServer((request: IncomingMessage, response) => {
  const url = new URL(request.url ?? "/", "http://registry.test")
  requests.push(url)
  const at = Number(url.searchParams.get("cursor") ?? 0)
  if (failures > 0 || at >= failFrom) {
    failures--
    response.writeHead(503).end("busy")
    return
  }
  const metadata = pages[at + 1] ? { nextCursor: String(at + 1) } : {}
  response
    .writeHead(200, { "Content-Type": "application/json" })
    .end(JSON.stringify({ servers: pages[at] ?? [], metadata }))
})

beforeAll(async () => {
  await new Promise<void>((resolve) => registry.listen(0, "127.0.0.1", resolve))
})

beforeEach(async () => {
  const { port } = registry.address() as AddressInfo
  settings.mcpRegistryUrl = `http://127.0.0.1:${port}`
  pages = []
  requests = []
  failures = 0
  failFrom = Number.POSITIVE_INFINITY
  await db.delete(mcpCatalog)
  await db.delete(mcpCatalogCopy)
})

afterAll(async () => {
  settings.mcpRegistryUrl = null
  registry.close()
  await db.delete(mcpCatalog)
  await db.delete(mcpCatalogCopy)
  await client.end()
})

type Fields = { status?: string; isLatest?: boolean; [key: string]: unknown }

function listed(name: string, fields: Fields = {}) {
  const { status = "active", isLatest = true, ...server } = fields
  const updatedAt = "2026-12-01T00:00:00Z"
  return {
    server: {
      name,
      description: `About ${name.split("/")[1]}`,
      version: "1.0.0",
      remotes: [{ type: "sse", url: "https://example.com/sse" }],
      ...server,
    },
    _meta: {
      "io.modelcontextprotocol.registry/official": {
        status,
        updatedAt,
        isLatest,
      },
    },
  }
}

const copy = () => copyCatalog({ wait: 1 })
const names = async (query = "") =>
  (await search(query, 0)).servers.map(({ name }) => name)

test("the first copy reads every page, and later ones only what changed", async () => {
  pages = [
    [listed("com.a/one"), listed("com.a/two")],
    [listed("com.b/three"), listed("com.b/old", { status: "deprecated" })],
  ]
  expect(await isCatalogMissing()).toBe(true)
  expect(await copy()).toEqual({ stored: 3, isWhole: true })
  expect(await isCatalogMissing()).toBe(false)
  expect(requests.map(({ search }) => search)).toEqual([
    "?limit=100&version=latest",
    "?limit=100&version=latest&cursor=1",
  ])
  expect(await names()).toEqual(["com.a/one", "com.a/two", "com.b/three"])

  requests = []
  pages = [
    [
      listed("com.a/one", { version: "2.0.0" }),
      listed("com.a/two", { status: "deleted" }),
    ],
  ]
  expect(await copy()).toEqual({ stored: 1, isWhole: false })
  const since = requests[0]?.searchParams.get("updated_since") ?? ""
  const age = Date.now() - new Date(since).getTime()
  expect(age).toBeGreaterThan(59 * 60 * 1000)
  expect(age).toBeLessThan(65 * 60 * 1000)
  expect(await names()).toEqual(["com.a/one", "com.b/three"])
  expect((await find("com.a/one"))?.version).toBe("2.0.0")
})

test("a registry that fails leaves the old copy and the old moment", async () => {
  pages = [[listed("com.a/one")]]
  await copy()
  const [before] = await db.select().from(mcpCatalogCopy)

  pages = [[listed("com.a/two")], [listed("com.a/three")]]
  failFrom = 1
  await expect(copy()).rejects.toThrow("answered 503")
  expect(await names()).toContain("com.a/one")
  expect(await db.select().from(mcpCatalogCopy)).toEqual([before])

  // One failure on the way is tried again.
  failFrom = Number.POSITIVE_INFINITY
  failures = 2
  await copy()
  expect((await names()).sort()).toEqual([
    "com.a/one",
    "com.a/three",
    "com.a/two",
  ])
})

test("once a month the whole list is read, and what is not in it goes", async () => {
  pages = [[listed("com.a/one"), listed("com.a/two")]]
  await copy()
  const longAgo = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000)
  await db.update(mcpCatalogCopy).set({ wholeAt: longAgo })

  // An empty answer is a fault of the registry, not a reason to remove all.
  pages = [[]]
  await expect(copy()).rejects.toThrow("is empty")
  expect(await names()).toHaveLength(2)

  pages = [[listed("com.a/two")]]
  expect(await copy()).toEqual({ stored: 1, isWhole: true })
  expect(await names()).toEqual(["com.a/two"])
})

test("a whole list that lost most of its servers removes none", async () => {
  pages = [["one", "two", "three"].map((name) => listed(`com.a/${name}`))]
  await copy()
  const longAgo = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000)
  await db.update(mcpCatalogCopy).set({ wholeAt: longAgo })
  pages = [[listed("com.a/two")]]
  await expect(copy()).rejects.toThrow("lost most")
  expect(await names()).toHaveLength(3)
})

test("another registry replaces the copy, and none makes no request", async () => {
  pages = [[listed("com.a/one")]]
  await copy()
  settings.mcpRegistryUrl = `${settings.mcpRegistryUrl}/other`
  pages = [[listed("com.b/two")]]
  expect(await copy()).toEqual({ stored: 1, isWhole: true })
  expect(await names()).toEqual(["com.b/two"])
  expect(await db.select().from(mcpCatalogCopy)).toHaveLength(1)

  requests = []
  settings.mcpRegistryUrl = null
  expect(await copy()).toBeNull()
  expect(requests).toEqual([])
})

test("what strangers wrote is kept as plain text within limits", async () => {
  pages = [
    [
      listed("com.a/one", {
        title: "One\u0000\u202e <b>",
        // Cut in the middle of a character, it could not be stored.
        description: `Line\n\n${"x".repeat(293)}\u{1f600}${"x".repeat(5_000)}`,
        repository: { url: "javascript:alert(1)", source: "github" },
        websiteUrl: "https://example.com/a",
        version: "1.0\u0007",
      }),
      listed("com.a/big", {
        remotes: Array.from({ length: 20 }, () => ({
          type: "sse",
          url: `https://example.com/${"x".repeat(1_900)}`,
          headers: Array.from({ length: 10 }, (_, at) => ({
            name: `X-${at}`,
            value: "y".repeat(1_900),
          })),
        })),
      }),
      listed("no name at all"),
      listed("com.a/older", { isLatest: false }),
      { server: null },
      "text",
      // The same one twice on a page.
      listed("com.a/one", { title: "Again" }),
    ],
  ]
  await copy()
  expect(await names()).toEqual(["com.a/one"])
  pages = [[pages[0]?.[0]]]
  await copy()
  const one = await find("com.a/one")
  expect(one).toMatchObject({
    title: "One <b>",
    version: "1.0",
    repositoryUrl: null,
    websiteUrl: "https://example.com/a",
    publisher: "a.com",
  })
  expect(one?.description).toBe(`Line ${"x".repeat(293)}…`)
})

test("a page without end and a page that is too large are failures", async () => {
  // Every page names itself as the next one.
  pages = [[listed("com.a/one")]]
  const answer = JSON.stringify({
    servers: [],
    metadata: { nextCursor: "same" },
  })
  const endless = createServer((_, response) => response.end(answer))
  const large = createServer((_, response) =>
    response.end(`"${"x".repeat(17 * 1024 * 1024)}"`)
  )
  try {
    for (const [server, reason] of [
      [endless, "has no end"],
      [large, "too large"],
    ] as const) {
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve)
      )
      const { port } = server.address() as AddressInfo
      settings.mcpRegistryUrl = `http://127.0.0.1:${port}`
      await expect(copy()).rejects.toThrow(reason)
    }
  } finally {
    endless.close()
    large.close()
  }
})

test("the oldest go when there are more than fit", async () => {
  pages = [[listed("com.a/one"), listed("com.a/two"), listed("com.a/three")]]
  await copy()
  await db
    .update(mcpCatalog)
    .set({ updatedAt: new Date("2020-01-01") })
    .where(eq(mcpCatalog.name, "com.a/two"))
  await keepNewest(db, 2)
  expect((await names()).sort()).toEqual(["com.a/one", "com.a/three"])
})

test("a search finds the start of words, the publisher's own server first", async () => {
  pages = [
    [
      listed("io.github.ada/weather-kit", { description: "Rain and stripe" }),
      listed("com.weather/mcp", { description: "Forecasts" }),
      listed("io.github.bob/tides", { description: "Better than weather" }),
      listed("com.stripe/mcp", { description: "Payments" }),
      listed("io.github.eve/stripe", { title: "Stripe stripe stripe" }),
    ],
  ]
  await copy()
  expect(await names("weath")).toHaveLength(3)
  expect(await names("weather")).toEqual([
    "com.weather/mcp",
    "io.github.ada/weather-kit",
    "io.github.bob/tides",
  ])
  expect((await names("Stripe MCP server"))[0]).toBe("com.stripe/mcp")
  expect(await names("weather payments")).toEqual([])
  // Nothing typed is taken for an operator.
  expect(await names("tides & !(weather | ':*")).toEqual([
    "io.github.bob/tides",
  ])
  expect(await names("&|!")).toHaveLength(5)
  expect((await names())[0]).toBe("com.stripe/mcp")
})

test("a long list comes in pages", async () => {
  pages = [Array.from({ length: 35 }, (_, at) => listed(`com.a/s${at}`))]
  await copy()
  const first = await search("", 0)
  expect(first.servers).toHaveLength(30)
  const second = await search("", first.next ?? 0)
  expect(second.servers).toHaveLength(5)
  expect(second.next).toBeNull()
  expect(await catalogState()).toMatchObject({ isEmpty: false })
})

test("a server goes from the catalogue into the bag, and to a newer version", async () => {
  const { account, tool } = await newTool()
  const listedAt = (version: string) =>
    listed("com.weather/mcp", {
      version,
      packages: [
        {
          registryType: "npm",
          identifier: "weather-mcp",
          version,
          transport: { type: "stdio" },
          environmentVariables: [
            { name: "WEATHER_KEY", isRequired: true, isSecret: true },
            { name: "UNITS" },
          ],
        },
      ],
    })
  pages = [[listedAt("1.0.0")]]
  await copy()
  const edit = (seenSeq: number, accountId = account.id) => ({
    accountId,
    bagId: tool.bagId,
    changeId: randomUUID(),
    seenSeq,
  })
  const shown = { entry: "com.weather/mcp", version: "1.0.0" }
  const wanted = { ...shown, option: 0, include: ["env:UNITS"], name: "sky" }

  const mallory = (await newAccount()).id
  await expect(
    bagEdits.addServer(edit(0, mallory), wanted)
  ).rejects.toMatchObject({ code: "not_found" })
  for (const wrong of [
    { ...wanted, version: "0.9.0" },
    { ...wanted, entry: "com.weather/none" },
    { ...wanted, option: 7 },
  ]) {
    await expect(bagEdits.addServer(edit(0), wrong)).rejects.toBeInstanceOf(
      bagEdits.EditRefused
    )
  }

  await bagEdits.addServer(edit(0), wanted)
  const path = "mcp/sky.json"
  const written = async () => JSON.parse((await tool.pull())[path] ?? "")
  const env = {
    WEATHER_KEY: "${MCP_SKY__WEATHER_KEY}",
    UNITS: "${MCP_SKY__UNITS}",
  }
  const args = ["-y", "weather-mcp@1.0.0"]
  const server = { name: "sky", transport: "stdio", command: "npx", args, env }
  expect(await written()).toEqual(server)
  await expect(bagEdits.addServer(edit(1), wanted)).rejects.toThrow("already")

  // A newer version in the catalogue changes nothing by itself.
  pages = [[listedAt("2.0.0")]]
  await copy()
  expect(await written()).toEqual(server)
  const view = { bagId: tool.bagId, name: "com.weather/mcp" }
  const inBag = { path, name: "sky", version: "1.0.0", newer: "2.0.0" }
  expect(await mcpCatalogView.detail(account.id, view)).toMatchObject({
    inBag: [inBag],
  })
  const newer = { ...shown, version: "2.0.0", path }
  await expect(
    bagEdits.updateServer(edit(1, mallory), newer)
  ).rejects.toMatchObject({ code: "not_found" })
  await bagEdits.updateServer(edit(1), newer)
  expect(await written()).toEqual({
    ...server,
    args: ["-y", "weather-mcp@2.0.0"],
  })
  expect(await mcpCatalogView.detail(account.id, view)).toMatchObject({
    inBag: [{ ...inBag, version: "2.0.0", newer: null }],
  })

  // An older version, or one that cannot be written, is no update.
  for (const version of ["1.5.0", "latest"]) {
    pages = [[listedAt(version)]]
    await copy()
    expect(await mcpCatalogView.detail(account.id, view)).toMatchObject({
      inBag: [{ ...inBag, version: "2.0.0", newer: null }],
    })
  }
  pages = [[listedAt("2.0.0")]]
  await copy()

  const list = { bagId: tool.bagId, query: "weather", offset: 0 }
  const { servers } = await mcpCatalogView.search(account.id, list)
  expect(servers).toMatchObject([
    { name: "com.weather/mcp", canBeAdded: true, isInBag: true },
  ])
  expect(servers[0]).not.toHaveProperty("entry")
  // What is in a bag is for its account alone.
  for (const look of [
    () => mcpCatalogView.search(mallory, list),
    () => mcpCatalogView.detail(mallory, view),
  ]) {
    await expect(look()).rejects.toMatchObject({ code: "not_found" })
  }

  settings.mcpRegistryUrl = null
  expect(await mcpCatalogView.search(account.id, list)).toEqual({
    servers: [],
    next: null,
  })
  expect(await mcpCatalogView.detail(account.id, view)).toBeNull()
  expect(await mcpCatalogView.screen(account.id)).toMatchObject({
    catalog: null,
  })
})
