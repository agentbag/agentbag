import { isDeepStrictEqual } from "node:util"
import { placeholdersIn } from "@agentbag/contract"
import { Refused } from "../disk.ts"
import { isObject, type JsonObject } from "../json-edit.ts"
import {
  editTomlTable,
  parseToml,
  removeTomlTable,
  type TomlValue,
} from "../toml-edit.ts"
import { type McpDialect, serverFrom, Unsupported } from "./mcp.ts"
import type { SettingsFile } from "./settings.ts"

const KEY = "mcp_servers"
const VARIABLE = /^\$\{([A-Za-z_]\w*)\}$/
const BEARER = /^Bearer \$\{([A-Za-z_]\w*)\}$/

/**
 * Codex reads no `${NAME}` in its values. It takes variables by their own name
 * (`env_vars`), for a header (`env_http_headers`) and for a bearer token.
 */
export function tomlDialect(file: SettingsFile): McpDialect {
  return {
    file,

    read(text) {
      const value = parseToml(text)
      if (!value) return "is not valid TOML"
      const servers = value[KEY]
      // A file that was emptied or made anew says nothing about its servers.
      if (servers === undefined) return null
      if (!isObject(servers)) return "has MCP servers in an unknown form"
      return Object.fromEntries(
        Object.entries(servers).map(([name, entry]) => [
          name,
          isObject(entry) ? plain(entry) : {},
        ])
      )
    },

    toServer(name, entry) {
      if (entry.command !== undefined) {
        const variables = localVariables(entry.env_vars).map((variable) => [
          variable,
          `\${${variable}}`,
        ])
        const env = {
          ...Object.fromEntries(variables),
          ...(isObject(entry.env) ? entry.env : {}),
        }
        const { command, args, cwd } = entry
        return serverFrom({ name, transport: "stdio", command, args, cwd, env })
      }
      if (entry.url === undefined) return "has neither a command nor a url"
      const headers: JsonObject = {}
      if (typeof entry.bearer_token_env_var === "string")
        headers.Authorization = `Bearer \${${entry.bearer_token_env_var}}`
      if (isObject(entry.env_http_headers))
        for (const [header, variable] of Object.entries(entry.env_http_headers))
          headers[header] = `\${${variable}}`
      if (isObject(entry.http_headers))
        Object.assign(headers, entry.http_headers)
      return serverFrom({ name, transport: "http", url: entry.url, headers })
    },

    write(text, server, current) {
      const { name, transport, command, args, cwd, url } = server
      for (const template of [command, cwd, url, ...(args ?? [])])
        if (template && placeholdersIn(template).length > 0)
          throw new Unsupported(
            "Codex reads variables only in the environment and in headers"
          )
      const values: Record<string, TomlValue | undefined> = {
        command: undefined,
        args: undefined,
        cwd: undefined,
        env: undefined,
        env_vars: undefined,
        url: undefined,
        bearer_token_env_var: undefined,
        http_headers: undefined,
        env_http_headers: undefined,
      }
      const missing: string[] = []
      if (transport === "stdio") {
        const env: Record<string, string> = {}
        const variables: string[] = []
        for (const [key, value] of Object.entries(server.env ?? {}))
          if (placeholdersIn(value).length === 0) env[key] = value
          else if (VARIABLE.exec(value)?.[1] === key) variables.push(key)
          else missing.push(key)
        Object.assign(values, {
          command,
          args: args ?? (current?.args === undefined ? undefined : []),
          cwd,
          env: Object.keys(env).length > 0 ? env : undefined,
          env_vars: variables.length > 0 ? variables : undefined,
        })
      } else if (transport === "http") {
        const plainHeaders: Record<string, string> = {}
        const fromEnv: Record<string, string> = {}
        values.url = url
        for (const [header, value] of Object.entries(server.headers ?? {})) {
          const variable = VARIABLE.exec(value)?.[1]
          const bearer = BEARER.exec(value)?.[1]
          if (placeholdersIn(value).length === 0) plainHeaders[header] = value
          else if (variable) fromEnv[header] = variable
          else if (bearer && /^authorization$/i.test(header))
            values.bearer_token_env_var = bearer
          else missing.push(header)
        }
        if (Object.keys(plainHeaders).length > 0)
          values.http_headers = plainHeaders
        if (Object.keys(fromEnv).length > 0) values.env_http_headers = fromEnv
      } else throw new Unsupported("Codex has no SSE servers")

      // Only what differs is written, so the rest keeps its form.
      const changes = Object.fromEntries(
        Object.entries(values).filter(
          ([key, value]) => !isDeepStrictEqual(value, current?.[key])
        )
      )
      if ("env_vars" in changes && Array.isArray(current?.env_vars)) {
        const old = current.env_vars
        if (isDeepStrictEqual(localVariables(old), values.env_vars ?? []))
          delete changes.env_vars
        else if (old.some((each) => typeof each !== "string"))
          throw new Refused("has environment variables in an unknown form")
      }
      const edited =
        Object.keys(changes).length > 0
          ? editTomlTable(text, [KEY, name], changes)
          : text
      return missing.length === 0
        ? { text: edited }
        : {
            text: edited,
            note: `Codex needs the value of ${missing.join(", ")} in config.toml`,
          }
    },

    remove(text, name) {
      const value = parseToml(text)?.[KEY]
      return isObject(value) && Object.hasOwn(value, name)
        ? removeTomlTable(text, [KEY, name])
        : text
    },
  }
}

/** Without the prototype that the parser gives its tables. */
function plain(value: unknown): JsonObject {
  return JSON.parse(
    JSON.stringify(value, (_, each) =>
      typeof each === "bigint" ? String(each) : each
    )
  )
}

function localVariables(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((each) => {
    if (typeof each === "string") return [each]
    if (!isObject(each) || typeof each.name !== "string") return []
    return each.source === "remote" ? [] : [each.name]
  })
}

/** Grok Build has the tables of Codex, but fills in `${NAME}` in any value. */
export function grokDialect(file: SettingsFile): McpDialect {
  return {
    ...tomlDialect(file),

    toServer(name, entry) {
      const { command, args, env, cwd, url, headers } = entry
      if (command !== undefined)
        return serverFrom({ name, transport: "stdio", command, args, env, cwd })
      if (url === undefined) return "has neither a command nor a url"
      return serverFrom({ name, transport: "http", url, headers })
    },

    write(text, server, current) {
      const { name, transport, command, args, env, cwd, url, headers } = server
      if (transport !== "stdio" && transport !== "http")
        throw new Unsupported("Grok Build has no SSE servers")
      const values: Record<string, TomlValue | undefined> = {
        command,
        args: args ?? (current?.args === undefined ? undefined : []),
        cwd,
        env: notEmpty(env),
        url,
        headers: notEmpty(headers),
      }
      const changes = Object.fromEntries(
        Object.entries(values).filter(
          ([key, value]) => !isDeepStrictEqual(value, current?.[key])
        )
      )
      if (Object.keys(changes).length === 0) return { text }
      return { text: editTomlTable(text, [KEY, name], changes) }
    },
  }
}

function notEmpty(values: Record<string, string> | undefined) {
  return values && Object.keys(values).length > 0 ? values : undefined
}
