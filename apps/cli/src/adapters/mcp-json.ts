import { type McpServer, placeholdersIn } from "@agentbag/contract"
import {
  editJson,
  isObject,
  type JsonObject,
  type JsonPath,
  parseJson,
  valueAt,
} from "../json-edit.ts"
import { type McpDialect, serverFrom, Unsupported } from "./mcp.ts"
import type { SettingsFile } from "./settings.ts"

type Entry = { entry: JsonObject; note?: string }

/** How one agent says in JSON what the bag says about a server. */
type JsonForm = {
  /** Where the list of servers is in the file. */
  at: JsonPath
  /** A deeper place, which is used where the file has it already. */
  deepAt?: JsonPath
  /** Which servers a rule for the whole file switches off. */
  isOff?: (settings: JsonObject, name: string) => boolean
  /** The keys we write. All others are the agent's or the user's. */
  managed: string[]
  toServer: (name: string, entry: JsonObject) => McpServer | string
  toEntry: (
    server: McpServer,
    old: JsonObject,
    current: JsonObject | undefined
  ) => Entry
}

export function dialectOf(file: SettingsFile, form: JsonForm): McpDialect {
  const { at, deepAt, managed } = form
  const isServer = (value: unknown) =>
    isObject(value) && typeof value.type === "string"
  /** The deeper list, which is no server by that name. */
  const deepIn = (value: unknown) => {
    const list = deepAt && valueAt(value, deepAt)
    return isServer(list) ? undefined : list
  }
  /** Next to a deeper list are other settings. A server there has a type. */
  const listIn = (value: unknown) => {
    const list = valueAt(value, at)
    if (!deepAt || !isObject(list)) return list
    return Object.fromEntries(
      Object.entries(list).filter(([, entry]) => isServer(entry))
    )
  }
  const placeOf = (value: unknown, name: string): JsonPath => {
    const list = listIn(value)
    const isHere = isObject(list) && Object.hasOwn(list, name)
    return deepAt && !isHere && isObject(deepIn(value)) ? deepAt : at
  }
  return {
    file,

    read(text) {
      const value = parseJson(text)
      if (!isObject(value)) return "is not valid JSON"
      const servers = listIn(value)
      const deep = deepIn(value) ?? {}
      if (servers === undefined) return null
      if (!isObject(servers) || !isObject(deep))
        return "has MCP servers in an unknown form"
      return Object.fromEntries(
        Object.entries({ ...deep, ...servers }).map(([name, entry]) => [
          name,
          isObject(entry) ? entry : {},
        ])
      )
    },

    isOff(text, name) {
      const value = parseJson(text)
      return isObject(value) && (form.isOff?.(value, name) ?? false)
    },

    toServer: form.toServer,

    write(text, server, current) {
      const old = Object.fromEntries(
        Object.entries(current ?? {}).filter(([key]) => !managed.includes(key))
      )
      const { entry, note } = form.toEntry(server, old, current)
      const place = placeOf(parseJson(text), server.name)
      const edited = editJson(text, [...place, server.name], entry)
      return note ? { text: edited, note } : { text: edited }
    },

    remove: (text, name) =>
      editJson(text, [...placeOf(parseJson(text), name), name], undefined),
  }
}

/** Claude Code and Copilot have nearly one form. */
export function jsonDialect(file: SettingsFile): McpDialect {
  return dialectOf(file, {
    at: ["mcpServers"],
    managed: ["type", "command", "args", "env", "cwd", "url", "headers"],
    toServer(name, entry) {
      const type = entry.type ?? "stdio"
      if (type === "stdio" || type === "local") {
        const { command, args, env, cwd } = entry
        return serverFrom({ name, transport: "stdio", command, args, env, cwd })
      }
      const transport = type === "streamable-http" ? "http" : String(type)
      if (transport !== "http" && transport !== "sse")
        return `is of the type "${transport}", which cannot be synced`
      const { url, headers } = entry
      return serverFrom({ name, transport, url, headers })
    },
    toEntry: file.agent === "copilot" ? copilotEntry : claudeEntry,
  })
}

/** The form that `claude mcp add` writes. */
function claudeEntry(server: McpServer, old: JsonObject): Entry {
  const { transport, command, args = [], env = {}, cwd, url } = server
  if (transport !== "stdio")
    return { entry: { type: transport, url, ...headersOf(server), ...old } }
  const entry = { type: "stdio", command, args, env, ...old }
  return cwd === undefined
    ? { entry }
    : { entry, note: "Claude Code cannot set its working folder" }
}

function copilotEntry(
  server: McpServer,
  old: JsonObject,
  current: JsonObject | undefined
): Entry {
  const { transport, command, args = [], env = {}, cwd, url } = server
  const rest = { ...old, tools: old.tools ?? ["*"] }
  if (transport === "stdio") {
    const type = current?.type === "stdio" ? "stdio" : "local"
    const folder = cwd === undefined ? {} : { cwd }
    return { entry: { type, command, args, env, ...folder, ...rest } }
  }
  if (transport !== "http" && transport !== "sse") throw new Unsupported()
  return { entry: { type: transport, url, ...headersOf(server), ...rest } }
}

function headersOf({ headers }: McpServer) {
  return headers ? { headers } : {}
}

/** The small differences between the agents that came after those two. */
export type JsonStyle = {
  /** For the user. */
  name: string
  at?: JsonPath
  deepAt?: JsonPath
  isOff?: JsonForm["isOff"]
  /** What a server on this machine has besides its command. */
  local?: JsonObject
  /** The program and its arguments are one list. */
  isList?: boolean
  /** The key of the environment. */
  env?: string
  /** It can start a server in another folder. */
  hasCwd?: boolean
  /** The key of the address, and what else tells the transport. */
  http: { key: string; also?: JsonObject }
  /** Left out when its docs name no way to say it. */
  sse?: { key: string; also?: JsonObject }
  /** What an address without a type is, when its key does not tell. */
  untyped?: "sse"
  /** How it writes a variable, and where it fills one in. Many do not. */
  variables?: { form: "$" | "env"; in: "all" | "values" }
}

/** Every way in which an agent may name the address of a server. */
const ADDRESSES = ["url", "httpUrl", "serverUrl"]
const TRANSPORTS: Record<string, "http" | "sse"> = {
  http: "http",
  "streamable-http": "http",
  streamableHttp: "http",
  remote: "http",
  sse: "sse",
}

export function styledDialect(file: SettingsFile, style: JsonStyle) {
  const { name: agent, env: envKey = "env", http, sse, variables } = style
  const { at = ["mcpServers"], deepAt, isOff } = style
  const { local = {}, isList, hasCwd } = style
  /** Two keys tell the two transports apart. */
  const isSse = (key: string) =>
    sse?.key === http.key ? style.untyped === "sse" : key === sse?.key

  const toServer = (name: string, entry: JsonObject): McpServer | string => {
    const address = ADDRESSES.find((key) => typeof entry[key] === "string")
    if (entry.command !== undefined) {
      const { command } = entry
      const [program, ...rest] = Array.isArray(command) ? command : [command]
      const args = Array.isArray(command) ? rest : entry.args
      return fromNative({
        name,
        transport: "stdio",
        command: program,
        args,
        env: entry[envKey],
        cwd: entry.cwd,
      })
    }
    if (!address) return "has neither a command nor a url"
    const said = entry.type ?? entry.transport
    const transport =
      said === undefined
        ? isSse(address)
          ? "sse"
          : "http"
        : TRANSPORTS[String(said)]
    if (!transport) return `is of the type "${said}", which cannot be synced`
    const { headers } = entry
    return fromNative({ name, transport, url: entry[address], headers })
  }

  /** The bag's form of the variables in every text of a server. */
  const fromNative = (value: Parameters<typeof serverFrom>[0]) =>
    serverFrom(
      variables?.form === "env"
        ? (eachText(value, (text) =>
            text.replace(/\$?\{env:([A-Za-z_]\w*)\}/g, "$${$1}")
          ) as typeof value)
        : value
    )

  /** `isList` is OpenCode's, which writes `{env:NAME}` without the dollar. */
  const toNative = (text: string) =>
    variables?.form === "env"
      ? text.replace(
          /\$\{([A-Za-z_]\w*)\}/g,
          isList ? "{env:$1}" : "$${env:$1}"
        )
      : text

  const toEntry = (server: McpServer, old: JsonObject): Entry => {
    const { transport, command, args = [], cwd, url } = server
    const isLocal = transport === "stdio"
    if (variables?.in !== "all")
      for (const text of [command, url, ...args])
        if (text && placeholdersIn(text).length > 0)
          throw new Unsupported(
            `${agent} reads no variables in a command or an address`
          )
    const missing: string[] = []
    const values = Object.fromEntries(
      Object.entries((isLocal ? server.env : server.headers) ?? {}).flatMap(
        ([key, value]) => {
          if (variables || placeholdersIn(value).length === 0)
            return [[key, toNative(value)]]
          missing.push(key)
          return []
        }
      )
    )
    const hasValues = Object.keys(values).length > 0
    const notes =
      missing.length > 0
        ? [`${agent} needs the value of ${missing.join(", ")} in ${file.path}`]
        : []
    if (!isLocal) {
      const remote = transport === "http" ? http : sse
      if (!remote) throw new Unsupported(`${agent} has no SSE servers`)
      const entry = {
        ...remote.also,
        [remote.key]: toNative(url ?? ""),
        ...(hasValues ? { headers: values } : {}),
        ...old,
      }
      return withNotes(entry, notes)
    }
    const program = toNative(command ?? "")
    const words = args.map(toNative)
    if (cwd !== undefined && !hasCwd)
      notes.push(`${agent} cannot set its working folder`)
    const entry = {
      ...local,
      ...(isList
        ? { command: [program, ...words] }
        : { command: program, args: words }),
      ...(hasValues ? { [envKey]: values } : {}),
      ...(cwd !== undefined && hasCwd ? { cwd: toNative(cwd) } : {}),
      ...old,
    }
    return withNotes(entry, notes)
  }

  return dialectOf(file, {
    at,
    ...(deepAt ? { deepAt } : {}),
    ...(isOff ? { isOff } : {}),
    managed: [
      "type",
      "transport",
      "command",
      "args",
      envKey,
      "headers",
      ...ADDRESSES,
      ...(hasCwd ? ["cwd"] : []),
    ],
    toServer,
    toEntry,
  })
}

function withNotes(entry: JsonObject, notes: string[]): Entry {
  return notes.length > 0 ? { entry, note: notes.join(". ") } : { entry }
}

function eachText(value: unknown, change: (text: string) => string): unknown {
  if (typeof value === "string") return change(value)
  if (Array.isArray(value)) return value.map((each) => eachText(each, change))
  if (!isObject(value)) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, each]) => [key, eachText(each, change)])
  )
}
