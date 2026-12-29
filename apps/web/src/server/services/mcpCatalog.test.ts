// biome-ignore-all lint/suspicious/noTemplateCurlyInString: placeholders of the bag
import { generateKeyPairSync, randomUUID } from "node:crypto"
import { request as ask, createServer, type IncomingMessage } from "node:http"
import https from "node:https"
import type { AddressInfo } from "node:net"
import { eq, sql } from "drizzle-orm"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest"
import type { RunKind } from "@/lib/mcp-catalog"
import { type Asked, checkSignature } from "../bot-testing"
import { client, db } from "../db"
import { mcpCatalog, mcpCatalogCopy, mcpPicture } from "../db/schema"
import { mcpPictureResponse } from "../mcp-picture-route"
import { settings } from "../settings"
import { newAccount, newTool } from "../testing"
import * as bagEdits from "./bagEdits"
import {
  catalogState,
  copyCatalog,
  find,
  keepNewest,
  kindsOf,
  needsWholeCopy,
  search,
} from "./mcpCatalog"
import * as mcpCatalogView from "./mcpCatalogView"
import { cleanPictures, pictureUrlOf } from "./mcpPictures"

/** What the registry answers next: pages of entries, or a failure. */
let pages: unknown[][] = []
let failures = 0
let failFrom = Number.POSITIVE_INFINITY
let requests: URL[] = []
let asked: Asked[] = []

const registry = createServer((request: IncomingMessage, response) => {
  const url = new URL(request.url ?? "/", "http://registry.test")
  requests.push(url)
  const { host, ...headers } = request.headers
  asked.push({ url: `http://${host}${request.url}`, headers })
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
  asked = []
  failures = 0
  failFrom = Number.POSITIVE_INFINITY
  await db.delete(mcpCatalog)
  await db.delete(mcpCatalogCopy)
  await db.delete(mcpPicture)
})

afterEach(() => vi.restoreAllMocks())

afterAll(async () => {
  settings.mcpRegistryUrl = null
  registry.close()
  await db.delete(mcpCatalog)
  await db.delete(mcpCatalogCopy)
  await db.delete(mcpPicture)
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

test("each request is signed when there is a signing key, and else none is", async () => {
  pages = [[listed("com.a/one")], [listed("com.b/two")]]
  await copy()
  const names = asked.flatMap(({ headers }) => Object.keys(headers))
  expect(names.filter((name) => name.startsWith("signature"))).toEqual([])

  asked = []
  settings.botSigningKey = generateKeyPairSync("ed25519").privateKey
  try {
    await copy()
    expect(asked.length).toBeGreaterThan(0)
    for (const request of asked) {
      const { signatureAgent } = await checkSignature(request)
      expect(signatureAgent?.uri).toBe(settings.origin)
    }
  } finally {
    settings.botSigningKey = null
  }
})

test("the first copy reads every page, and later ones only what changed", async () => {
  pages = [
    [listed("com.a/one"), listed("com.a/two")],
    [listed("com.b/three"), listed("com.b/old", { status: "deprecated" })],
  ]
  expect(await needsWholeCopy()).toBe(true)
  expect(await copy()).toEqual({ stored: 3, isWhole: true })
  expect(await needsWholeCopy()).toBe(false)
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

const packaged = (registryType: string, identifier: string) => ({
  registryType,
  identifier,
  version: "1.0.0",
  transport: { type: "stdio" },
})

test("a name too long for the index stops nothing", async () => {
  const long = Array.from({ length: 2_000 }, (_, at) =>
    String.fromCodePoint(0x4e00 + ((at * 7_919) % 20_000))
  ).join("")
  pages = [
    [
      listed("com.a/one"),
      listed("com.a/long", {
        packages: [packaged("npm", long), packaged("npm", "short")],
        remotes: [{ type: "sse", url: `https://${long.slice(0, 1_900)}/sse` }],
      }),
    ],
    [listed("com.a/two")],
  ]
  expect(await copy()).toEqual({ stored: 3, isWhole: true })
  const [row] = await db
    .select({ targets: mcpCatalog.targets })
    .from(mcpCatalog)
    .where(eq(mcpCatalog.name, "com.a/long"))
  expect(row?.targets).toEqual(["short"])
})

test("an entry that the database refuses is left out alone", async () => {
  const said = vi.spyOn(console, "error").mockImplementation(() => {})
  // Stands for a limit that nobody has thought of.
  await db.execute(sql`
    create function refuse_entry() returns trigger language plpgsql as $$
    begin raise exception 'too large' using errcode = '54000'; end $$`)
  await db.execute(sql`
    create trigger refuse_entry before insert on mcp_catalog for each row
    when (new.name = 'com.a/bad') execute function refuse_entry()`)
  try {
    pages = [
      ["one", "bad", "two"].map((name) => listed(`com.a/${name}`)),
      [listed("com.a/three")],
    ]
    expect(await copy()).toEqual({ stored: 3, isWhole: true })
    expect(await names()).toEqual(["com.a/one", "com.a/three", "com.a/two"])
    expect(said.mock.calls.join()).toContain("com.a/bad")
  } finally {
    await db.execute(sql`drop trigger refuse_entry on mcp_catalog`)
    await db.execute(sql`drop function refuse_entry`)
  }
})

test("a kind goes together with the words, and is what a row says", async () => {
  const remotes = { remotes: [] }
  pages = [
    [
      listed("com.a/remote"),
      listed("com.a/npm", {
        packages: [packaged("npm", "a")],
        ...remotes,
      }),
      listed("com.a/both", { packages: [packaged("pypi", "a")] }),
      listed("com.a/docker", {
        packages: [packaged("oci", "docker.io/a/b:1")],
        ...remotes,
      }),
      listed("com.a/file", {
        packages: [packaged("mcpb", "https://example.com/a.mcpb")],
        ...remotes,
      }),
      listed("com.a/broken", { remotes: [{ type: 1 }], packages: ["x"] }),
    ],
  ]
  await copy()
  const kind = async (kind: RunKind, query = "") =>
    (await search(query, 0, { kind })).servers.map(({ name }) => name)
  // A part that breaks the schema is there too, as one that cannot be added.
  expect(await kind("remote")).toEqual([
    "com.a/both",
    "com.a/broken",
    "com.a/remote",
  ])
  expect(await kind("npm")).toEqual(["com.a/npm"])
  expect(await kind("pypi")).toEqual(["com.a/both"])
  expect(await kind("oci")).toEqual(["com.a/docker"])
  expect(await kind("other")).toEqual(["com.a/broken", "com.a/file"])
  expect(await kind("remote", "both")).toEqual(["com.a/both"])
  expect(await kind("npm", "both")).toEqual([])
  // The database and the screen read the same out of an entry.
  const rows = await db.select().from(mcpCatalog)
  expect(rows).toHaveLength(6)
  for (const { name, kinds, entry } of rows) {
    expect([name, kinds]).toEqual([name, kindsOf(entry).kinds])
  }
})

test("only the servers of this bag, however long the catalogue is", async () => {
  const { account, tool } = await newTool()
  pages = [
    [
      ...Array.from({ length: 40 }, (_, at) => listed(`com.a/s${at}`)),
      listed("com.z/npm", { packages: [packaged("npm", "z")], remotes: [] }),
      listed("com.z/other", { packages: [packaged("npm", "o")], remotes: [] }),
      // The same host as many others, and another address there.
      listed("com.z/remote", {
        remotes: [
          { type: "streamable-http", url: "https://example.com/z/mcp" },
        ],
      }),
    ],
  ]
  await copy()
  const inBag = async (more: { query?: string; kind?: RunKind } = {}) => {
    const wanted = { bagId: tool.bagId, query: "", offset: 0, inBag: true }
    const found = await mcpCatalogView.search(account.id, {
      ...wanted,
      ...more,
    })
    expect(found.next).toBeNull()
    expect(found.servers.every((server) => server.isInBag)).toBe(true)
    return found.servers.map(({ name }) => name)
  }
  expect(await inBag()).toEqual([])
  for (const [seenSeq, entry] of ["com.z/npm", "com.z/remote"].entries()) {
    const edit = {
      accountId: account.id,
      bagId: tool.bagId,
      changeId: randomUUID(),
      seenSeq,
    }
    const name = `z${seenSeq}`
    const shown = { entry, version: "1.0.0", option: 0, include: [], name }
    await bagEdits.addServer(edit, shown)
  }
  expect((await inBag()).sort()).toEqual(["com.z/npm", "com.z/remote"])
  expect(await inBag({ kind: "npm" })).toEqual(["com.z/npm"])

  // Its address is only whole with the values that the entry gives itself.
  pages[0]?.push(
    listed("com.z/region", {
      remotes: [
        {
          type: "streamable-http",
          url: "https://{region}.z.example/mcp",
          variables: { region: { default: "us" } },
        },
      ],
    })
  )
  await copy()
  await bagEdits.addServer(
    {
      accountId: account.id,
      bagId: tool.bagId,
      changeId: randomUUID(),
      seenSeq: 2,
    },
    {
      entry: "com.z/region",
      version: "1.0.0",
      option: 0,
      include: [],
      name: "region",
    }
  )
  expect(JSON.stringify(await tool.pull())).toContain("https://us.z.example")
  expect(await inBag({ query: "region" })).toEqual(["com.z/region"])
  expect(await inBag({ query: "remote" })).toEqual(["com.z/remote"])
})

test("until the whole list was read again, the screen says so", async () => {
  const { account } = await newTool()
  pages = [[listed("com.a/one")]]
  await copy()
  const state = async () =>
    (await mcpCatalogView.screen(account.id))?.catalog?.isUpdating
  expect(await state()).toBe(false)
  // As the migration leaves it.
  await db.update(mcpCatalogCopy).set({ wholeAt: new Date(0) })
  expect(await state()).toBe(true)
  await copy()
  expect(await state()).toBe(false)
})

test("a picture is the maker's own, or of the account that published it", () => {
  const icon = (src: string, size?: string, mimeType?: string) => ({
    src,
    ...(size && { sizes: [size] }),
    ...(mimeType && { mimeType }),
  })
  const at = "https://example.com"
  const of = (...icons: unknown[]) => pictureUrlOf("com.a/one", icons)
  expect(
    of(icon(`${at}/16.png`, "16x16"), icon(`${at}/512.png`, "512x512"))
  ).toBe(`${at}/512.png`)
  expect(
    of(icon(`${at}/512.png`, "512x512"), icon(`${at}/96.png`, "96x96"))
  ).toBe(`${at}/96.png`)
  expect(of(icon(`${at}/16.png`, "16x16"))).toBe(`${at}/16.png`)
  for (const none of [
    icon(`${at}/a.svg`),
    icon(`${at}/a`, "64x64", "image/svg+xml"),
    icon("http://example.com/a.png"),
    icon("https://10.0.0.1/a.png"),
    icon("data:image/png;base64,AAAA"),
    icon(`${at}/${"a".repeat(600)}.png`),
    // Short as it is written, and far too long as an address.
    icon(`${at}/${"\u4e2d".repeat(300)}.png`),
    { src: 1 },
    null,
  ]) {
    expect(of(none)).toBeNull()
  }
  // A name under io.github belongs to that account; a repository proves nothing.
  expect(pictureUrlOf("io.github.ada/kit")).toBe(
    "https://github.com/ada.png?size=96"
  )
  expect(pictureUrlOf("io.github.ada/kit", [icon(`${at}/a.png`)])).toBe(
    `${at}/a.png`
  )
  expect(pictureUrlOf("com.stripe/mcp")).toBe(
    "https://github.com/stripe.png?size=96"
  )
  expect(pictureUrlOf("constructor")).toBeNull()
})

/** A PNG of 64 by 64, as far as anybody looks at it here. */
const PNG = Buffer.concat(
  [
    Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"),
    Buffer.from("00000040000000400806000000", "hex"),
  ],
  80
)

type Answer = {
  status?: number
  headers?: Record<string, string>
  body?: Buffer | string
  /** The answer waits for it. */
  after?: Promise<unknown>
}

/** Stands in for the makers' web servers. Answers with the addresses asked. */
async function makers(answers: Record<string, Answer>) {
  const asked: string[] = []
  const server = createServer(async (request, response) => {
    const address = `https://${request.headers.host}${request.url}`
    asked.push(address)
    const {
      status = 200,
      headers,
      body = "",
      after,
    } = answers[address] ?? {
      status: 404,
    }
    await after
    response.writeHead(status, headers).end(body)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  vi.spyOn(https, "request").mockImplementation(((
    url: URL,
    { headers, signal }: https.RequestOptions,
    onAnswer: (answer: IncomingMessage) => void
  ) =>
    ask(
      {
        port,
        host: "127.0.0.1",
        path: `${url.pathname}${url.search}`,
        headers: { ...(headers as object), host: url.host },
        ...(signal && { signal }),
      },
      onAnswer
    )) as typeof https.request)
  return { asked, stop: () => server.close() }
}

const pictured = (name: string, src: string) =>
  listed(name, { icons: [{ src }] })

async function pictureAt(path: string, headers = new Headers()) {
  const url = new URL(path, settings.origin)
  return mcpPictureResponse(new Request(url, { headers }))
}
/** Moves everything that is known about pictures so many minutes back. */
const later = (minutes: number) =>
  db.update(mcpPicture).set({
    staleAt: sql`${mcpPicture.staleAt} - make_interval(mins => ${minutes})`,
  })
const pathOf = (name: string) =>
  `/api/mcp-picture?${new URLSearchParams({ name })}`

test("a picture comes from this server, is read once, and only for who is signed in", async () => {
  const { account, tool } = await newTool()
  const { headers } = account.browser
  const maker = await makers({
    "https://a.com/logo": {
      // What the maker says about it is not passed on.
      headers: { "content-type": "text/html", "set-cookie": "a=b" },
      body: PNG,
    },
  })
  try {
    pages = [[pictured("com.a/one", "https://a.com/logo"), listed("com.a/two")]]
    await copy()
    const list = { bagId: tool.bagId, query: "", offset: 0 }
    const { servers } = await mcpCatalogView.search(account.id, list)
    const picture = servers[0]?.picture ?? ""
    expect(picture).toMatch(/^\/api\/mcp-picture\?name=com\.a%2Fone&v=\w{8}$/)
    expect(servers[1]?.picture).toBeNull()
    // The maker's address stays here.
    expect(JSON.stringify(servers)).not.toContain("a.com/logo")
    const view = { bagId: tool.bagId, name: "com.a/one" }
    const detail = await mcpCatalogView.detail(account.id, view)
    expect(detail).toMatchObject({ picture })
    expect(detail).not.toHaveProperty("pictureUrl")

    expect((await pictureAt(picture)).status).toBe(401)
    expect(maker.asked).toEqual([])
    // Many at once are one request.
    const answers = await Promise.all(
      Array.from({ length: 5 }, () => pictureAt(picture, headers))
    )
    for (const answer of answers) {
      expect(answer.status).toBe(200)
      expect(Buffer.from(await answer.arrayBuffer())).toEqual(PNG)
      expect(Object.fromEntries(answer.headers)).toEqual({
        "content-type": "image/png",
        "cache-control": "private, max-age=604800",
        "content-security-policy": "default-src 'none'; sandbox",
        "x-content-type-options": "nosniff",
      })
    }
    expect((await pictureAt(picture, headers)).status).toBe(200)
    expect(maker.asked).toEqual(["https://a.com/logo"])

    // The address asked for is only a name of the catalogue.
    for (const name of [
      "com.a/two",
      "https://a.com/logo",
      "",
      "x".repeat(300),
    ]) {
      expect((await pictureAt(pathOf(name), headers)).status).toBe(404)
    }
    expect(maker.asked).toHaveLength(1)

    settings.mcpPictures = false
    expect((await pictureAt(picture, headers)).status).toBe(404)
    const off = await mcpCatalogView.search(account.id, list)
    expect(off.servers.every((server) => server.picture === null)).toBe(true)
  } finally {
    settings.mcpPictures = true
    maker.stop()
  }
})

test("what is no small picture is refused, and not asked for again", async () => {
  const { account, tool } = await newTool()
  const { headers } = account.browser
  const to = (location: string) => ({ status: 302, headers: { location } })
  const answers: Record<string, Answer> = {
    "https://a.com/gone": { status: 404, body: PNG },
    "https://a.com/svg": {
      headers: { "content-type": "image/png" },
      body: "<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>",
    },
    "https://a.com/page": { body: "<!doctype html><title>Hello</title>" },
    "https://a.com/large": { body: Buffer.concat([PNG], 129 * 1024) },
    // Without a length it is cut off where it gets too long.
    "https://a.com/long": {
      headers: { "transfer-encoding": "chunked" },
      body: Buffer.concat([PNG], 129 * 1024),
    },
    "https://a.com/plain": to("http://a.com/ok"),
    "https://a.com/inside": to("https://127.0.0.1/ok"),
    "https://a.com/cloud": to("https://169.254.169.254/ok"),
    "https://a.com/loop": to("/loop"),
    "https://a.com/ok": { body: PNG },
  }
  const maker = await makers(answers)
  try {
    const refused = Object.keys(answers).slice(0, -1)
    pages = [
      [
        ...refused.map((url) => pictured(`com.a/${url.slice(14)}`, url)),
        pictured("com.a/ok", "https://a.com/ok"),
      ],
    ]
    await copy()
    for (const url of refused) {
      const path = pathOf(`com.a/${url.slice(14)}`)
      const answer = await pictureAt(path, headers)
      expect([url, answer.status]).toEqual([url, 404])
      expect(answer.headers.get("cache-control")).toBe("no-store")
    }
    expect(maker.asked).not.toContain("https://a.com/ok")
    const before = maker.asked.length
    for (const url of refused) {
      await pictureAt(pathOf(`com.a/${url.slice(14)}`), headers)
    }
    expect(maker.asked).toHaveLength(before)
    // The browser is not told to ask for those either.
    const list = { bagId: tool.bagId, query: "", offset: 0 }
    const { servers } = await mcpCatalogView.search(account.id, list)
    expect(
      servers.flatMap(({ name, picture }) => (picture ? [name] : []))
    ).toEqual(["com.a/ok"])
  } finally {
    maker.stop()
  }
})

test("a picture that could not be read for now is tried within hours", async () => {
  const { account, tool } = await newTool()
  const { headers } = account.browser
  const answers: Record<string, Answer> = {
    "https://a.com/busy": { status: 429 },
    "https://a.com/broken": { status: 503 },
    "https://a.com/gone": { status: 404 },
  }
  const maker = await makers(answers)
  try {
    pages = [
      Object.keys(answers).map((url) =>
        pictured(`com.a/${url.slice(14)}`, url)
      ),
    ]
    await copy()
    const statuses = () =>
      Promise.all(
        ["busy", "broken", "gone"].map(
          async (name) =>
            (await pictureAt(pathOf(`com.a/${name}`), headers)).status
        )
      )
    const offered = async () => {
      const list = { bagId: tool.bagId, query: "", offset: 0 }
      const { servers } = await mcpCatalogView.search(account.id, list)
      return servers.flatMap(({ name, picture }) => (picture ? [name] : []))
    }
    expect(await statuses()).toEqual([404, 404, 404])
    expect(await offered()).toEqual([])
    for (const url of Object.keys(answers)) answers[url] = { body: PNG }
    await later(50)
    expect(await statuses()).toEqual([404, 404, 404])
    await later(20)
    // The browser is told to ask for them again.
    expect((await offered()).sort()).toEqual(["com.a/broken", "com.a/busy"])
    expect(await statuses()).toEqual([200, 200, 404])
    await later(3 * 24 * 60)
    expect(await statuses()).toEqual([200, 200, 200])
  } finally {
    maker.stop()
  }
})

test("one account cannot have pictures read without end", async () => {
  const [greedy, other] = [await newAccount(), await newAccount()]
  const urls = Array.from({ length: 130 }, (_, at) => `https://a.com/${at}`)
  const maker = await makers(
    Object.fromEntries(urls.map((url) => [url, { body: PNG }]))
  )
  try {
    pages = [urls.map((url, at) => pictured(`com.a/s${at}`, url))]
    await copy()
    const status = async (at: number, { browser }: typeof greedy) =>
      (await pictureAt(pathOf(`com.a/s${at}`), browser.headers)).status
    const seen: number[] = []
    for (const at of urls.keys()) seen.push(await status(at, greedy))
    expect(seen).toEqual(urls.map((_, at) => (at < 120 ? 200 : 429)))
    expect(maker.asked).toHaveLength(120)
    // What is here already costs nothing, and nobody else is held back.
    expect(await status(0, greedy)).toBe(200)
    expect(await status(129, other)).toBe(200)
    expect(maker.asked).toHaveLength(121)
  } finally {
    maker.stop()
  }
})

test("a new picture takes the place of the oldest when there are too many", async () => {
  const { headers } = (await newAccount()).browser
  const maker = await makers({ "https://a.com/new": { body: PNG } })
  try {
    pages = [[pictured("com.a/new", "https://a.com/new")]]
    await copy()
    await db.execute(sql`
      insert into mcp_picture (url, type, bytes, stale_at)
      select 'https://old.example/' || n, 'image/png', '\\x00',
        now() + make_interval(mins => n)
      from generate_series(1, 3000) as n`)
    expect((await pictureAt(pathOf("com.a/new"), headers)).status).toBe(200)
    expect(await db.$count(mcpPicture)).toBe(3_000)
    const [oldest] = await db
      .select()
      .from(mcpPicture)
      .where(eq(mcpPicture.url, "https://old.example/1"))
    expect(oldest).toBeUndefined()
  } finally {
    maker.stop()
  }
})

test("an old picture is read again, and stays when its maker is down", async () => {
  const { headers } = (await newAccount()).browser
  const answers: Record<string, Answer> = {
    "https://a.com/logo": { body: PNG },
  }
  const maker = await makers(answers)
  try {
    pages = [[pictured("com.a/one", "https://a.com/logo")]]
    await copy()
    const status = async () =>
      (await pictureAt(pathOf("com.a/one"), headers)).status
    const DAY = 24 * 60
    expect(await status()).toBe(200)
    await later(29 * DAY)
    expect(await status()).toBe(200)
    expect(maker.asked).toHaveLength(1)
    answers["https://a.com/logo"] = { status: 500 }
    await later(2 * DAY)
    expect(await status()).toBe(200)
    expect(await status()).toBe(200)
    expect(maker.asked).toHaveLength(2)
    // Its maker took it away.
    answers["https://a.com/logo"] = { status: 404 }
    await later(70)
    expect(await status()).toBe(404)
    expect(maker.asked).toHaveLength(3)
  } finally {
    maker.stop()
  }
})

test("only a few pictures are read at once, and a crowd is sent away", async () => {
  // More than one, because each of them may only ask for so many.
  const crowd = [await newAccount(), await newAccount()]
  let open = () => {}
  const after = new Promise<void>((resolve) => {
    open = resolve
  })
  const urls = Array.from({ length: 210 }, (_, at) => `https://a.com/${at}`)
  const maker = await makers(
    Object.fromEntries(urls.map((url) => [url, { body: PNG, after }]))
  )
  try {
    pages = [urls.map((url, at) => pictured(`com.a/s${at}`, url))]
    await copy()
    const answers = urls.map((_, at) =>
      pictureAt(pathOf(`com.a/s${at}`), crowd[at % 2]?.browser.headers)
    )
    // Six are being read and two hundred wait.
    let refused = 0
    for (const answer of answers) {
      answer.then(({ status }) => {
        if (status === 503) refused++
      })
    }
    await vi.waitFor(() => expect(refused).toBe(4), 10_000)
    expect(maker.asked.length).toBeLessThanOrEqual(6)
    open()
    const all = (await Promise.all(answers)).map(({ status }) => status)
    expect(all.filter((status) => status === 503)).toHaveLength(4)
    expect(all.filter((status) => status === 200)).toHaveLength(206)
    // Nothing was kept about those that were sent away.
    expect(await db.$count(mcpPicture)).toBe(206)
  } finally {
    open()
    maker.stop()
  }
})

test("pictures that no server has any more go, and the oldest of too many", async () => {
  pages = [
    ["one", "two", "none"].map((name) =>
      pictured(`com.a/${name}`, `https://a.com/${name}`)
    ),
  ]
  await copy()
  const kept = (name: string, day: number, bytes: Buffer | null = PNG) => ({
    url: `https://a.com/${name}`,
    type: bytes && "image/png",
    bytes,
    staleAt: new Date(2026, 0, day),
  })
  await db
    .insert(mcpPicture)
    .values([
      kept("one", 1),
      kept("two", 2),
      kept("none", 1, null),
      kept("left", 3),
    ])
  await cleanPictures(1)
  const left = await db.select({ url: mcpPicture.url }).from(mcpPicture)
  expect(left.map(({ url }) => url).sort()).toEqual([
    "https://a.com/none",
    "https://a.com/two",
  ])
})
