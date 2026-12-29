import { stat } from "node:fs/promises"
import { dirname } from "node:path"
import { isDeepStrictEqual } from "node:util"
import {
  canonicalJson,
  MCP_TRANSPORTS,
  McpServer,
  parseBagPath,
  placeholdersIn,
  stripMcpSecrets,
} from "@agentbag/contract"
import { identityOf, Refused, sha256 } from "../disk.ts"
import { messageOf } from "../io.ts"
import type { JsonObject } from "../json-edit.ts"
import type { Note } from "../state.ts"
import {
  decode,
  editText,
  hashOf,
  keepCopy,
  nothingFound,
  readText,
  type SettingsFile,
} from "./settings.ts"
import type { Found, Outcome, Place, Scan, Source } from "./types.ts"

/** How one agent writes its MCP servers. */
export type McpDialect = {
  file: SettingsFile
  /** The servers by name. A text says why the file cannot be used. */
  read: (text: string) => Record<string, JsonObject> | null | string
  /** The server with its secrets still in it, or why there is none. */
  toServer: (name: string, entry: JsonObject) => McpServer | string
  /** Whether a rule elsewhere in the file switches a server off. */
  isOff?: (text: string, name: string) => boolean
  /** Writes a server over the entry with the same name. */
  write: (
    text: string,
    server: McpServer,
    current: JsonObject | undefined
  ) => { text: string; note?: string }
  remove: (text: string, name: string) => string
}

/** One agent's list of MCP servers, one bag file for each. */
export function mcpServers(place: Place, dialect: McpDialect): Source {
  const { agent, path: file } = dialect.file
  const id = `mcp:${agent}:${file}`
  const items = () => place.ledger.sources[id]?.items ?? {}

  /** The bag file for a server: the one it has already, or a new name. */
  const pathOf = (name: string): string => {
    const known = Object.entries(items()).find(([, item]) => item.key === name)
    if (known) return known[0]
    for (const [path, { text }] of Object.entries(place.ledger.files))
      if (path.startsWith("mcp/") && readServer(text)?.name === name)
        return path
    return `mcp/${fileName(name)}.json`
  }

  const foundAt = (
    path: string,
    name: string,
    entry: JsonObject,
    mtimeMs: number,
    text: string
  ): Found | string => {
    const hash = hashOf(entry)
    const item = items()[path]
    const bagFile = place.ledger.files[path]
    if (item?.hash === hash) {
      const bytes = Buffer.from(bagFile?.text ?? "")
      const { entry: known, read } = item
      return { path, entry: known, bytes, hash, mtimeMs, key: name, read }
    }
    // In the bag it would be on, and so in every other agent.
    if (
      entry.disabled === true ||
      entry.enabled === false ||
      dialect.isOff?.(text, name)
    )
      return "is switched off, so it stays only here"
    const raw = dialect.toServer(name, entry)
    if (typeof raw === "string") return raw
    const now = strip(place, path, raw)
    const bag = readServer(bagFile?.text)
    let server = now
    if (bag) {
      const base =
        readServer(item?.read) ?? projection(place, path, dialect, bag, entry)
      server = base ? mergeServer(base, now, raw, bag) : now
    }
    const same = bag && isDeepStrictEqual(clone(server), clone(bag))
    const bytes = Buffer.from(
      same && bagFile?.text ? bagFile.text : canonicalJson(server)
    )
    return {
      path,
      entry: { sha256: sha256(bytes), size: bytes.length },
      bytes,
      hash,
      mtimeMs,
      key: name,
      read: canonicalJson(now),
    }
  }

  /** Says which values of an entry stay on this machine, without them. */
  const heldBack = (path: string, name: string, entry: JsonObject): Note[] => {
    const raw = dialect.toServer(name, entry)
    if (typeof raw === "string") return []
    const here = placeholdersIn(canonicalJson(raw))
    const newIn = (text: string) =>
      placeholdersIn(text).filter((variable) => !here.includes(variable))
    const stripped = newIn(canonicalJson(strip(place, path, raw)))
    if (stripped.length === 0) return []
    // The bag may have other names for them already.
    const named = newIn(place.ledger.files[path]?.text ?? "")
    const variables = named.length > 0 ? named : stripped
    const why = `a secret in it stays on this machine. Other machines need the value of ${variables.join(", ")}`
    return [{ kind: "held", what: `MCP server ${name} (${file})`, why }]
  }

  return {
    id,
    agent,
    label: `MCP servers in ${file}`,
    belongs: (path) => parseBagPath(path)?.kind === "mcp",
    takes: () => true,

    async scan(): Promise<Scan> {
      let text: string | null
      try {
        text = await readText(file)
      } catch (error) {
        return nothingFound(file, messageOf(error))
      }
      if (text === null) return nothingFound()
      const servers = dialect.read(text)
      if (servers === null) return nothingFound()
      if (typeof servers === "string") return nothingFound(file, servers)
      const { mtimeMs } = await stat(file)
      const scan: Scan = {
        identity: await identityOf(dirname(file)),
        isThere: true,
        found: new Map(),
        isUnclear: (path) => unclear.has(path),
        notes: [],
      }
      const unclear = new Set<string>()
      for (const [name, entry] of Object.entries(servers).sort(byName)) {
        const path = pathOf(name)
        const found = foundAt(path, name, entry, mtimeMs, text)
        if (typeof found !== "string") {
          scan.found.set(path, found)
          scan.notes.push(...heldBack(path, name, entry))
          continue
        }
        unclear.add(path)
        const what = `MCP server ${name} (${file})`
        scan.notes.push({ kind: "skipped", what, why: found })
      }
      return scan
    },

    async commit(operations) {
      const outcomes = new Map<string, Outcome>()
      const change = (original: string): string => {
        let text = original
        for (const { path, item, next } of operations) {
          try {
            if (!next) {
              if (item?.key) text = dialect.remove(text, item.key)
              outcomes.set(path, { kind: "done", hash: "" })
              continue
            }
            const server = readServer(decode(next.bytes))
            const known: readonly string[] = MCP_TRANSPORTS
            if (!server || !known.includes(server.transport)) {
              const why = "is of a kind this version does not know"
              outcomes.set(path, { kind: "unsupported", why })
              continue
            }
            const { name } = server
            if (item?.key && item.key !== name)
              text = dialect.remove(text, item.key)
            const servers = dialect.read(text)
            if (typeof servers === "string") throw new Refused(servers)
            const current = servers ? own(servers, name) : undefined
            if (current && pathOf(name) !== path)
              throw new Refused("another MCP server has its name")
            const raw = current && dialect.toServer(name, current)
            const filled =
              raw && typeof raw !== "string"
                ? keepLiterals(server, raw, strip(place, path, raw))
                : server
            const written = dialect.write(text, filled, current)
            text = written.text
            const after = dialect.read(text)
            const entry =
              after && typeof after !== "string" ? own(after, name) : undefined
            const back = entry && dialect.toServer(name, entry)
            if (!entry || !back || typeof back === "string")
              throw new Refused("could not be written")
            outcomes.set(path, {
              kind: "done",
              hash: hashOf(entry),
              key: name,
              read: canonicalJson(strip(place, path, back)),
              ...(written.note ? { note: written.note } : {}),
            })
          } catch (error) {
            const kind =
              error instanceof Unsupported ? "unsupported" : "refused"
            outcomes.set(path, { kind, why: messageOf(error) })
          }
        }
        return text
      }
      try {
        if (operations.some(({ isOwn }) => isOwn))
          await keepCopy(place, dialect.file)
        await editText(place, dialect.file, change)
      } catch (error) {
        const why = messageOf(error)
        for (const { path } of operations)
          outcomes.set(path, { kind: "refused", why })
      }
      return outcomes
    },
  }
}

/** The agent has no way to say this. */
export class Unsupported extends Error {}

function byName([a]: [string, unknown], [b]: [string, unknown]): number {
  return a < b ? -1 : 1
}

function own<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

function clone(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value))
}

export function readServer(text: string | undefined): McpServer | undefined {
  if (!text) return undefined
  try {
    return McpServer.safeParse(JSON.parse(text)).data
  } catch {
    return undefined
  }
}

/** The same on every machine, and different for "Docs" and "docs". */
function fileName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 50)
    .replace(/^-|-$/g, "")
  return slug === name
    ? name
    : `${slug || "server"}-${sha256(name).slice(0, 8)}`
}

/** Canonical and without secrets. Other servers keep their variable names. */
function strip(place: Place, path: string, raw: McpServer): McpServer {
  const taken = new Set<string>()
  for (const [other, { text }] of Object.entries(place.ledger.files))
    if (other !== path && other.startsWith("mcp/"))
      for (const name of placeholdersIn(text ?? "")) taken.add(name)
  return stripMcpSecrets(raw, taken).server
}

/** What this agent would say after we wrote the bag's server there. */
function projection(
  place: Place,
  path: string,
  dialect: McpDialect,
  bag: McpServer,
  current: JsonObject
): McpServer | undefined {
  try {
    const { text } = dialect.write("", bag, undefined)
    const servers = dialect.read(text)
    if (!servers || typeof servers === "string") return undefined
    const raw = dialect.toServer(bag.name, own(servers, bag.name) ?? current)
    return typeof raw === "string" ? undefined : strip(place, path, raw)
  } catch {
    return undefined
  }
}

const FIELDS = ["transport", "command", "args", "cwd", "url"] as const
const MAPS = ["env", "headers"] as const

/**
 * The bag's server with what changed in one agent's settings. What this agent
 * cannot say, and keys that only a later tool knows, stay as they are.
 */
function mergeServer(
  base: McpServer,
  now: McpServer,
  raw: McpServer,
  bag: McpServer
): McpServer {
  const merged: McpServer = { ...bag }
  const set = (key: (typeof FIELDS)[number]) => {
    if (isDeepStrictEqual(base[key], now[key])) return
    // Only the name of a variable differs, and here its value is written out.
    const isFilledIn =
      !isDeepStrictEqual(raw[key], now[key]) &&
      isDeepStrictEqual(shapeOf(now[key]), shapeOf(bag[key]))
    if (isFilledIn) return
    if (now[key] === undefined) delete merged[key]
    else Object.assign(merged, { [key]: now[key] })
  }
  FIELDS.forEach(set)
  for (const key of MAPS) {
    const before = base[key] ?? {}
    const after = now[key] ?? {}
    const result = new Map(Object.entries(bag[key] ?? {}))
    for (const name of new Set([
      ...Object.keys(before),
      ...Object.keys(after),
    ])) {
      const value = own(after, name)
      if (own(before, name) === value) continue
      const isFilledIn =
        value !== undefined &&
        value !== own(raw[key] ?? {}, name) &&
        shapeOf(value) === shapeOf(result.get(name))
      if (isFilledIn) continue
      if (value === undefined) result.delete(name)
      else result.set(name, value)
    }
    if (result.size > 0) merged[key] = Object.fromEntries(result)
    else delete merged[key]
  }
  return merged
}

/** A template without the names of its variables. */
function shapeOf<T>(template: T): T | string | unknown[] {
  if (Array.isArray(template)) return template.map(shapeOf)
  if (typeof template !== "string") return template
  return template.replace(/\$\{[A-Za-z_]\w*\}/g, "$${}")
}

/**
 * Fills in the secrets that this machine's settings already hold where the bag
 * has a variable. `stripped` is the same entry as it would go into the bag.
 */
function keepLiterals(
  server: McpServer,
  raw: McpServer,
  stripped: McpServer
): McpServer {
  const keep = (
    template: string | undefined,
    literal: string | undefined,
    literalTemplate: string | undefined
  ) =>
    template !== undefined &&
    literal !== undefined &&
    placeholdersIn(template).length > 0 &&
    literal !== literalTemplate
      ? literal
      : template
  const filled: McpServer = { ...server }
  for (const key of MAPS) {
    const map = server[key]
    if (!map) continue
    filled[key] = Object.fromEntries(
      Object.entries(map).map(([name, template]) => [
        name,
        keep(
          template,
          own(raw[key] ?? {}, name),
          own(stripped[key] ?? {}, name)
        ) ?? template,
      ])
    )
  }
  for (const key of ["command", "url", "cwd"] as const)
    if (shapeOf(server[key]) === shapeOf(stripped[key])) {
      const value = keep(server[key], raw[key], stripped[key])
      if (value !== undefined) filled[key] = value
    }
  if (server.args)
    filled.args = server.args.map((template, i) => {
      const fits = (j: number) =>
        shapeOf(stripped.args?.[j]) === shapeOf(template)
      const j = fits(i) ? i : (stripped.args ?? []).findIndex((_, k) => fits(k))
      return keep(template, raw.args?.[j], stripped.args?.[j]) ?? template
    })
  return filled
}

/** Checks the form of what an agent's settings say. */
export function serverFrom(value: {
  name: string
  transport: string
  [key: string]: unknown
}): McpServer | string {
  const defined = Object.fromEntries(
    Object.entries(value).filter(([, each]) => each !== undefined)
  )
  const { data } = McpServer.safeParse(defined)
  return data ?? "has a form this version does not know"
}
