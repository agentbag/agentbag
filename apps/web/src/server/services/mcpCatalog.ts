import {
  and,
  arrayContains,
  arrayOverlaps,
  desc,
  eq,
  inArray,
  lt,
  ne,
  type SQL,
  sql,
} from "drizzle-orm"
import { z } from "zod"
import {
  CatalogEntry,
  plainText,
  publisherOf,
  RUN_KINDS,
  type RunKind,
  runOptions,
  targetsOf,
  titleOf,
} from "@/lib/mcp-catalog"
import { signedHeaders } from "../bot-auth"
import { type Database, db } from "../db"
import { QueryError } from "../db/query-errors"
import { mcpCatalog, mcpCatalogCopy } from "../db/schema"
import { readBody } from "../read-body"
import { settings } from "../settings"
import { cleanPictures, pictureUrlOf } from "./mcpPictures"

/*
 * Our copy of the MCP Registry (https://modelcontextprotocol.io/registry). A job
 * makes it; a page view never asks the registry. Everything in it is untrusted:
 * strangers wrote it, and nobody checked it.
 */

const HOUR = 60 * 60 * 1000
/** Deleted servers are told as changes; this finds what was not told. */
const WHOLE_AFTER = 30 * 24 * HOUR
const PAGE_SIZE = 100
/** Two million servers. A registry that goes on after that is broken. */
const MOST_PAGES = 20_000
const MOST_PAGE_BYTES = 16 * 1024 * 1024
const MOST_ENTRY_CHARACTERS = 96 * 1024
const MOST_ENTRIES = 200_000
const PAGE_TIMEOUT = 30_000
const TRIES = 4

const ListedServer = z.object({
  server: z.object({
    name: z
      .string()
      .max(200)
      .regex(/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/),
    title: z.string().optional(),
    description: z.string(),
    version: z.string().max(255),
    repository: z.object({ url: z.string() }).optional().catch(undefined),
    websiteUrl: z.string().optional().catch(undefined),
    icons: z.array(z.unknown()).optional().catch(undefined),
    packages: z.array(z.unknown()).nullish(),
    remotes: z.array(z.unknown()).nullish(),
  }),
  _meta: z.object({
    "io.modelcontextprotocol.registry/official": z.object({
      status: z.string(),
      updatedAt: z.coerce.date(),
      isLatest: z.boolean(),
    }),
  }),
})
const Page = z.object({
  servers: z.array(z.unknown()).max(1_000),
  metadata: z.object({ nextCursor: z.string().max(2_000).nullish() }),
})

type Row = typeof mcpCatalog.$inferInsert

/** What one entry becomes: a row, or a name that is no longer offered. */
function readEntry(
  raw: unknown,
  copiedAt: Date
): Row | { gone: string } | null {
  const { success, data } = ListedServer.safeParse(raw)
  if (!success) return null
  const { server, _meta: meta } = data
  const { status, updatedAt, isLatest } =
    meta["io.modelcontextprotocol.registry/official"]
  if (!isLatest) return null
  const { name } = server
  if (status !== "active") return { gone: name }
  const entry = CatalogEntry.parse({
    packages: (server.packages ?? []).slice(0, 20),
    remotes: (server.remotes ?? []).slice(0, 20),
  })
  if (JSON.stringify(entry).length > MOST_ENTRY_CHARACTERS) {
    return { gone: name }
  }
  const { publisher, key } = publisherOf(name)
  return {
    name,
    title: titleOf(name, server.title),
    description: plainText(server.description),
    version: plainText(server.version, 100),
    publisher,
    publisherKey: key,
    repositoryUrl: webAddress(server.repository?.url),
    websiteUrl: webAddress(server.websiteUrl),
    entry,
    targets: targetsOf(entry),
    pictureUrl: pictureUrlOf(name, server.icons),
    updatedAt,
    copiedAt,
  }
}

/** An address that a link may open, or `null`. */
function webAddress(text: string | undefined) {
  if (!text || text.length > 500) return null
  const url = URL.canParse(text) ? new URL(text) : null
  const isWeb = url?.protocol === "https:" || url?.protocol === "http:"
  return isWeb && !url.username && !url.password ? url.href : null
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function fetchPage(address: URL) {
  const answer = await fetch(address, {
    headers: { Accept: "application/json", ...signedHeaders(address) },
    redirect: "error",
    signal: AbortSignal.timeout(PAGE_TIMEOUT),
  })
  if (!answer.ok) {
    await answer.body?.cancel()
    throw new Error(`The MCP Registry answered ${answer.status}`)
  }
  const body = await readBody(answer.body, MOST_PAGE_BYTES)
  if (!body) throw new Error("The MCP Registry sent a page that is too large")
  return Page.parse(JSON.parse(body.toString("utf8")))
}

/** One failure on the way must not cost the pages before it. */
async function fetchPatiently(address: URL, wait: number) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetchPage(address)
    } catch (error) {
      if (attempt === TRIES) throw error
      await pause(wait * 4 ** (attempt - 1))
    }
  }
}

async function* pagesOf(registry: string, since: Date | null, wait: number) {
  const address = new URL(`${registry}/v0.1/servers`)
  address.searchParams.set("limit", String(PAGE_SIZE))
  address.searchParams.set("version", "latest")
  if (since) address.searchParams.set("updated_since", since.toISOString())
  for (let page = 0; page < MOST_PAGES; page++) {
    const { servers, metadata } = await fetchPatiently(address, wait)
    yield servers
    const { nextCursor } = metadata
    if (!nextCursor) return
    if (nextCursor === address.searchParams.get("cursor")) break
    address.searchParams.set("cursor", nextCursor)
  }
  throw new Error("The list of the MCP Registry has no end")
}

async function store(servers: unknown[], copiedAt: Date) {
  const rows = new Map<string, Row>()
  const gone = new Set<string>()
  for (const raw of servers) {
    const read = readEntry(raw, copiedAt)
    if (!read) continue
    if ("gone" in read) gone.add(read.gone)
    else rows.set(read.name, read)
  }
  const removed = [...gone].filter((name) => !rows.has(name))
  if (removed.length > 0) {
    await db.delete(mcpCatalog).where(inArray(mcpCatalog.name, removed))
  }
  return write([...rows.values()])
}

/** Whether PostgreSQL refused what was in the rows, and not the work itself. */
const isRefused = (error: unknown) =>
  error instanceof QueryError && /^(?:22|23|54)/.test(error.code)

/**
 * Writes the rows and answers how many it wrote. Strangers make the entries, so
 * one that the database refuses is left out and does not stop the others.
 */
async function write(rows: Row[]): Promise<number> {
  if (rows.length === 0) return 0
  const given = (column: string) => sql.raw(`excluded."${column}"`)
  try {
    await db
      .insert(mcpCatalog)
      .values(rows)
      .onConflictDoUpdate({
        target: mcpCatalog.name,
        set: {
          title: given("title"),
          description: given("description"),
          version: given("version"),
          publisher: given("publisher"),
          publisherKey: given("publisher_key"),
          repositoryUrl: given("repository_url"),
          websiteUrl: given("website_url"),
          entry: given("entry"),
          targets: given("targets"),
          pictureUrl: given("picture_url"),
          updatedAt: given("updated_at"),
          copiedAt: given("copied_at"),
        },
      })
    return rows.length
  } catch (error) {
    if (!isRefused(error)) throw error
    const [only] = rows
    if (only && rows.length === 1) {
      const { code } = error as QueryError
      console.error(`Left out the MCP server ${only.name}: ${code}`)
      return 0
    }
  }
  const half = Math.ceil(rows.length / 2)
  return (await write(rows.slice(0, half))) + (await write(rows.slice(half)))
}

/**
 * Whether the whole list of the registry in use has to be read: it never was, it
 * was long ago, or a migration that needs more of it says so.
 */
export async function needsWholeCopy() {
  const registry = settings.mcpRegistryUrl
  if (!registry) return false
  const [copy] = await db
    .select({ wholeAt: mcpCatalogCopy.wholeAt })
    .from(mcpCatalogCopy)
    .where(eq(mcpCatalogCopy.registryUrl, registry))
  return !copy || isOld(copy.wholeAt, new Date())
}

const isOld = (wholeAt: Date, now: Date) =>
  now.getTime() - wholeAt.getTime() > WHOLE_AFTER

/**
 * Brings the copy up to date: with what the registry changed since the last
 * time, or with the whole list. When the registry fails on the way, the old
 * servers stay, and the next run starts from the same moment.
 */
export async function copyCatalog({ wait = 2_000 } = {}) {
  const registry = settings.mcpRegistryUrl
  if (!registry) return null
  const startedAt = new Date()
  const [copy] = await db
    .select()
    .from(mcpCatalogCopy)
    .where(eq(mcpCatalogCopy.registryUrl, registry))
  const isWhole = !copy || isOld(copy.wholeAt, startedAt)
  // An hour more, in case its clock and ours differ.
  const since = isWhole ? null : new Date(copy.upTo.getTime() - HOUR)

  let stored = 0
  for await (const servers of pagesOf(registry, since, wait)) {
    stored += await store(servers, startedAt)
  }
  if (isWhole && stored === 0) throw new Error("The MCP Registry is empty")
  if (isWhole && copy && stored < (await db.$count(mcpCatalog)) / 2) {
    // More likely a fault of the registry or of our reading than the truth.
    throw new Error("The MCP Registry lost most of its servers")
  }

  await db.transaction(async (tx) => {
    if (isWhole) {
      await tx.delete(mcpCatalog).where(lt(mcpCatalog.copiedAt, startedAt))
    }
    await keepNewest(tx, MOST_ENTRIES)
    const wholeAt = isWhole ? startedAt : copy.wholeAt
    await tx
      .delete(mcpCatalogCopy)
      .where(ne(mcpCatalogCopy.registryUrl, registry))
    await tx
      .insert(mcpCatalogCopy)
      .values({ registryUrl: registry, upTo: startedAt, wholeAt })
      .onConflictDoUpdate({
        target: mcpCatalogCopy.registryUrl,
        set: { upTo: startedAt, wholeAt },
      })
  })
  await cleanPictures()
  return { stored, isWhole }
}

export async function keepNewest(tx: Pick<Database, "delete">, most: number) {
  await tx.delete(mcpCatalog).where(
    sql`${mcpCatalog.name} in (
      select ${mcpCatalog.name} from ${mcpCatalog}
      order by ${mcpCatalog.updatedAt} desc, ${mcpCatalog.name} offset ${most}
    )`
  )
}

// What the screen reads

export const CATALOG_PAGE = 30
/** Of the servers that may be those of a bag. Many share one large host. */
const MOST_CANDIDATES = 2_000
/** Nobody reads further, and each page costs more than the one before. */
const LAST_OFFSET = 600

/**
 * Servers that the makers of well-known services publish themselves: the
 * registry checked that the domain or the GitHub name is theirs. They come
 * first when nothing is searched, because the newest are mostly unknown.
 */
const WELL_KNOWN = [
  "io.github.github/github-mcp-server",
  "io.github.upstash/context7",
  "io.github.microsoft/playwright-mcp",
  "io.github.ChromeDevTools/chrome-devtools-mcp",
  "io.github.getsentry/sentry-mcp",
  "com.figma.mcp/mcp",
  "app.linear/linear",
  "com.notion/mcp",
  "com.supabase/mcp",
  "com.neon/mcp",
  "com.stripe/mcp",
  "com.cloudflare.mcp/mcp",
  "com.atlassian/atlassian-mcp-server",
  "co.huggingface/hf-mcp-server",
  "io.github.mongodb-js/mongodb-mcp-server",
  "io.github.modelcontextprotocol/server-filesystem",
]

/** In nearly every entry: with another word they say nothing. */
const EVERYWHERE = new Set(["mcp", "server", "servers"])

function wordsOf(query: string) {
  const words = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]+/gu))]
  const telling = words.filter((word) => !EVERYWHERE.has(word))
  return (telling.length > 0 ? telling : words).slice(0, 8)
}

type Filter = {
  kind?: RunKind | undefined
  /** All that have one of these come at once: `usedBy` has the last word. */
  targets?: string[] | undefined
}

/** One page of the servers that hold every word, or start with it. */
export async function search(
  query: string,
  offset: number,
  { kind, targets }: Filter = {}
) {
  if (targets?.length === 0) return { servers: [], next: null }
  const words = wordsOf(query)
  const isKnown = sql`${mcpCatalog.name} in ${WELL_KNOWN}`
  const place = sql`array_position(${sql.param(WELL_KNOWN)}::text[], ${mcpCatalog.name})`
  let where: SQL | undefined
  let order: SQL[] = [sql`${place} asc nulls last`]
  if (words.length > 0) {
    // Letters and digits only, so none of them is an operator.
    const text = words.map((word) => `${word}:*`).join(" & ")
    const wanted = sql`to_tsquery('simple', ${text})`
    where = sql`${mcpCatalog.search} @@ ${wanted}`
    order = [
      sql`${isKnown} desc`,
      sql`(${inArray(mcpCatalog.publisherKey, words)}) desc`,
      sql`ts_rank(${mcpCatalog.search}, ${wanted}) desc`,
    ]
  }
  const found = await db
    .select({
      name: mcpCatalog.name,
      title: mcpCatalog.title,
      description: mcpCatalog.description,
      version: mcpCatalog.version,
      publisher: mcpCatalog.publisher,
      repositoryUrl: mcpCatalog.repositoryUrl,
      entry: mcpCatalog.entry,
      pictureUrl: mcpCatalog.pictureUrl,
    })
    .from(mcpCatalog)
    .where(
      and(
        where,
        kind && arrayContains(mcpCatalog.kinds, [kind]),
        targets && arrayOverlaps(mcpCatalog.targets, targets)
      )
    )
    .orderBy(...order, desc(mcpCatalog.updatedAt), mcpCatalog.name)
    .limit(targets ? MOST_CANDIDATES : CATALOG_PAGE + 1)
    .offset(offset)
  if (targets) return { servers: found, next: null }
  const servers = found.slice(0, CATALOG_PAGE)
  const next = offset + CATALOG_PAGE
  return {
    servers,
    next: found.length > CATALOG_PAGE && next <= LAST_OFFSET ? next : null,
  }
}

/** How a server can be run, each kind once, in the order of `RUN_KINDS`. */
export function kindsOf(entry: CatalogEntry) {
  const options = runOptions(entry)
  const kinds = new Set(options.map(({ kind }) => kind))
  return {
    kinds: (Object.keys(RUN_KINDS) as RunKind[]).filter((kind) =>
      kinds.has(kind)
    ),
    canBeAdded: options.some(({ problem }) => problem === null),
  }
}

/** One server of the catalogue, or `null`. */
export async function find(name: string) {
  const [row] = await db
    .select({
      name: mcpCatalog.name,
      title: mcpCatalog.title,
      description: mcpCatalog.description,
      version: mcpCatalog.version,
      publisher: mcpCatalog.publisher,
      publisherKey: mcpCatalog.publisherKey,
      repositoryUrl: mcpCatalog.repositoryUrl,
      websiteUrl: mcpCatalog.websiteUrl,
      entry: mcpCatalog.entry,
      pictureUrl: mcpCatalog.pictureUrl,
      updatedAt: mcpCatalog.updatedAt,
    })
    .from(mcpCatalog)
    .where(eq(mcpCatalog.name, name))
  return row ?? null
}

/** When the copy was last made, and whether there is one and it is whole. */
export async function catalogState() {
  const [copy] = await db
    .select({ upTo: mcpCatalogCopy.upTo, wholeAt: mcpCatalogCopy.wholeAt })
    .from(mcpCatalogCopy)
    .limit(1)
  const [any] = await db
    .select({ name: mcpCatalog.name })
    .from(mcpCatalog)
    .limit(1)
  return {
    upTo: copy?.upTo ?? null,
    isEmpty: !any,
    /** A migration that adds a column puts this moment back to the start. */
    isUpdating: copy?.wholeAt.getTime() === 0,
  }
}
