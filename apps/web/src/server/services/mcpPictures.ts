import { createHash } from "node:crypto"
import { and, eq, gt, inArray, isNull, notExists, sql } from "drizzle-orm"
import { z } from "zod"
import { MCP_PICTURE_PATH } from "@/lib/mcp-catalog"
import { type Database, db } from "../db"
import { mcpCatalog, mcpPicture } from "../db/schema"
import { pictureType } from "../picture"
import { NothingThere, publicAddress, readPublic } from "../public-fetch"
import { settings } from "../settings"
import { limit } from "./rateLimits"

/*
 * The pictures of the MCP servers. Their makers name them in the registry, and
 * strangers wrote that, so a browser never loads one from there: it would tell
 * them who looks. This server reads each once, checks it, keeps it in the
 * database and hands it out itself.
 */

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
/** A picture is read again after this, and one that was not there sooner. */
const FRESH = 30 * DAY
const FRESH_WITHOUT = 3 * DAY
/** After a failure that passes by itself, such as a server that is busy. */
const FRESH_FAILED = HOUR
const MOST_BYTES = 128 * 1024
const MOST_PICTURES = 3_000
const WAIT = 8_000
const AT_ONCE = 6
const MOST_WAITING = 200
/**
 * What one account may have read: a few pages of the list in a minute, less than
 * may wait, so that it cannot hold up the others.
 */
const LIMITS = [
  { name: "minute", max: 120, seconds: 60 },
  { name: "hour", max: 600, seconds: 60 * 60 },
]
/** Any number will do, as long as nothing else in the database uses it. */
const KEEP_LOCK = 7_262_011

const TYPES = ["image/png", "image/jpeg", "image/webp"]
/** On a sharp screen a row shows it with this many pixels. */
const WANTED_SIDE = 64

const LONGEST_URL = 500

const Icon = z.object({
  src: z.string().max(LONGEST_URL),
  mimeType: z.string().optional().catch(undefined),
  sizes: z.array(z.string()).optional().catch(undefined),
})

/** Makers of well-known servers whose entries have no picture we can use. */
const OWNERS: Record<string, string> = {
  "com.figma.mcp/mcp": "figma",
  "com.notion/mcp": "makenotion",
  "com.neon/mcp": "neondatabase",
  "com.stripe/mcp": "stripe",
  "com.cloudflare.mcp/mcp": "cloudflare",
  "com.atlassian/atlassian-mcp-server": "atlassian",
  "co.huggingface/hf-mcp-server": "huggingface",
}

/**
 * Where the picture of a server is: the smallest of its own that is large enough,
 * or the picture of the GitHub account that the registry saw publish it. An
 * entry's repository proves nothing, so no picture is taken from that.
 */
export function pictureUrlOf(name: string, icons: unknown[] = []) {
  const usable = icons.slice(0, 20).flatMap((raw) => {
    const { data: icon } = Icon.safeParse(raw)
    const url = icon && publicAddress(icon.src)
    // It gets longer when it is written as an address.
    if (!url || url.href.length > LONGEST_URL) return []
    const isKnown = icon.mimeType
      ? TYPES.includes(icon.mimeType)
      : !/\.(?:svg|gif|ico)$/i.test(url.pathname)
    const side = Number(/^(\d+)x\d+$/.exec(icon.sizes?.[0] ?? "")?.[1] ?? 256)
    return isKnown ? [{ url, side }] : []
  })
  const large = usable.filter(({ side }) => side >= WANTED_SIDE)
  const [best] =
    large.length > 0
      ? large.sort((a, b) => a.side - b.side)
      : usable.sort((a, b) => b.side - a.side)
  if (best) return best.url.href
  const owner =
    (Object.hasOwn(OWNERS, name) && OWNERS[name]) ||
    /^io\.github\.([a-z0-9-]{1,39})\//i.exec(name)?.[1]
  return owner ? `https://github.com/${owner}.png?size=96` : null
}

const isOn = () => settings.mcpPictures && settings.mcpRegistryUrl !== null

type Pictured = { name: string; pictureUrl: string | null }

/**
 * The addresses on this server for the pictures of these servers, by name.
 * Without those that are known to have none for now.
 */
export async function picturePaths(servers: Pictured[]) {
  const urls = servers.flatMap(({ pictureUrl }) => pictureUrl ?? [])
  if (!isOn() || urls.length === 0) return new Map<string, string>()
  const without = await db
    .select({ url: mcpPicture.url })
    .from(mcpPicture)
    .where(
      and(
        inArray(mcpPicture.url, urls),
        isNull(mcpPicture.bytes),
        gt(mcpPicture.staleAt, new Date())
      )
    )
  const missing = new Set(without.map(({ url }) => url))
  return new Map(
    servers.flatMap(({ name, pictureUrl }) => {
      if (!pictureUrl || missing.has(pictureUrl)) return []
      // Another picture gets another address, so a browser may keep this one.
      const version = createHash("sha256").update(pictureUrl).digest("hex")
      const query = new URLSearchParams({ name, v: version.slice(0, 8) })
      return [[name, `${MCP_PICTURE_PATH}?${query}`] as const]
    })
  )
}

type Picture = { type: string; bytes: Uint8Array }

/**
 * The picture of a server of the catalogue. `null` when it has none, `busy` when
 * too many are being read right now, `limited` when this account asked for too
 * many that are not here yet.
 */
export async function pictureOf(
  accountId: string,
  name: string
): Promise<Picture | null | "busy" | "limited"> {
  if (!isOn()) return null
  const [row] = await db
    .select({ url: mcpCatalog.pictureUrl, kept: mcpPicture })
    .from(mcpCatalog)
    .leftJoin(mcpPicture, eq(mcpPicture.url, mcpCatalog.pictureUrl))
    .where(eq(mcpCatalog.name, name))
  if (!row?.url) return null
  const { url, kept } = row
  const old =
    kept?.type && kept.bytes ? { type: kept.type, bytes: kept.bytes } : null
  if (kept && kept.staleAt.getTime() > Date.now()) return old
  if (!reading.has(url)) {
    for (const { name, max, seconds } of LIMITS) {
      const key = `mcp-pictures:${name}:${accountId}`
      const { allowed } = await limit(key, max, seconds)
      if (!allowed) return old ?? "limited"
    }
  }
  return readOnce(url, old)
}

const reading = new Map<string, Promise<Picture | null>>()
const waiting: (() => void)[] = []
let running = 0

/** Many who ask for one picture share one request for it. */
function readOnce(url: string, old: Picture | null) {
  const asked = reading.get(url)
  if (asked) return asked
  if (waiting.length >= MOST_WAITING) return old ?? "busy"
  const started = inTurn(() => readAndKeep(url, old)).finally(() =>
    reading.delete(url)
  )
  reading.set(url, started)
  return started
}

async function inTurn<T>(work: () => Promise<T>) {
  if (running >= AT_ONCE) {
    // Whoever ends hands its place over, so `running` stays as it is.
    await new Promise<void>((resolve) => waiting.push(resolve))
  } else running++
  try {
    return await work()
  } finally {
    const next = waiting.shift()
    if (next) next()
    else running--
  }
}

async function readAndKeep(url: string, old: Picture | null) {
  const found = await read(url)
  // A maker whose server is down for a moment keeps the picture.
  const picture = found === "later" ? old : found
  const fresh = found === "later" ? FRESH_FAILED : found ? FRESH : FRESH_WITHOUT
  const kept = {
    type: picture?.type ?? null,
    bytes: picture?.bytes ?? null,
    staleAt: new Date(Date.now() + fresh),
  }
  await db.transaction(async (tx) => {
    // One after the other: two that each remove the same old ones could
    // otherwise wait for one another.
    await tx.execute(sql`select pg_advisory_xact_lock(${KEEP_LOCK})`)
    await tx
      .insert(mcpPicture)
      .values({ url, ...kept })
      .onConflictDoUpdate({ target: mcpPicture.url, set: kept })
    if (picture) await keepFew(tx)
  })
  return picture
}

/** `null` when there is none, `later` when that cannot be said now. */
async function read(url: string): Promise<Picture | null | "later"> {
  try {
    const limits = { accept: TYPES.join(", "), most: MOST_BYTES, wait: WAIT }
    const bytes = await readPublic(url, limits)
    const type = pictureType(bytes)
    return type ? { type, bytes } : null
  } catch (error) {
    return error instanceof NothingThere ? null : "later"
  }
}

/** Takes out those that no server names any more, and too many. */
export async function cleanPictures(most = MOST_PICTURES) {
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${KEEP_LOCK})`)
    await tx
      .delete(mcpPicture)
      .where(
        notExists(
          tx
            .select({ one: sql`1` })
            .from(mcpCatalog)
            .where(eq(mcpCatalog.pictureUrl, mcpPicture.url))
        )
      )
    await keepFew(tx, most)
  })
}

/** Takes out the oldest pictures beyond the most that are kept. */
async function keepFew(tx: Pick<Database, "delete">, most = MOST_PICTURES) {
  await tx.delete(mcpPicture).where(
    sql`${mcpPicture.url} in (
      select ${mcpPicture.url} from ${mcpPicture}
      where ${mcpPicture.bytes} is not null
      order by ${mcpPicture.staleAt} desc, ${mcpPicture.url} offset ${most}
    )`
  )
}
