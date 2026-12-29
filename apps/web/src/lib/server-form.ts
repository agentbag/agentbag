import {
  canonicalJson,
  type McpServer,
  McpServerInput,
  placeholdersIn,
  stripMcpSecrets,
} from "@agentbag/contract"

/*
 * An MCP server as a person fills it in: lists are one text with an entry on
 * each line, as they stand in the docs of a server and in an `.env` file.
 */

export type ServerForm = {
  name: string
  transport: "stdio" | "http" | "sse"
  command: string
  args: string
  env: string
  url: string
  headers: string
}

export const EMPTY_SERVER: ServerForm = {
  name: "",
  transport: "stdio",
  command: "",
  args: "",
  env: "",
  url: "",
  headers: "",
}

/** What is wrong with one field, for the person who filled it in. */
export type FieldProblem = { field: keyof ServerForm; message: string }

type Read = { server: McpServerInput } | { problem: FieldProblem }

/**
 * The server that a form describes. `rest` is the server as it was, for what the
 * form has no field for.
 */
export function readServerForm(form: ServerForm, rest: object = {}): Read {
  const { name, transport } = form
  const kept: Record<string, unknown> = { ...rest, name, transport }
  for (const key of ["command", "args", "env", "url", "headers"]) {
    delete kept[key]
  }
  if (transport === "stdio") {
    const command = form.command.trim()
    if (!command) return wrong("command", "Enter the command.")
    const args = linesOf(form.args)
    const env = pairsOf(form.env, "=")
    if (typeof env === "string") {
      return wrong("env", `Write "${env}" as NAME=value.`)
    }
    Object.assign(kept, {
      command,
      ...(args.length > 0 && { args }),
      ...(Object.keys(env).length > 0 && { env }),
    })
  } else {
    const url = form.url.trim()
    if (!/^(?:https?:\/\/|\$\{)\S+$/i.test(url)) {
      return wrong("url", "Enter an address that starts with https://.")
    }
    const headers = pairsOf(form.headers, ":")
    if (typeof headers === "string") {
      return wrong("headers", `Write "${headers}" as Name: value.`)
    }
    Object.assign(kept, {
      url,
      ...(Object.keys(headers).length > 0 && { headers }),
    })
  }
  const { success, data } = McpServerInput.safeParse(kept)
  return success
    ? { server: data }
    : wrong("name", "This server cannot be written into a bag.")
}

const wrong = (field: keyof ServerForm, message: string) => ({
  problem: { field, message },
})

const linesOf = (text: string) =>
  text.split(/\r?\n/).filter((line) => line.trim() !== "")

/** The entries of `NAME=value` lines, or the name on the line that is none. */
function pairsOf(text: string, sign: "=" | ":") {
  const pairs: [string, string][] = []
  for (const line of linesOf(text)) {
    const at = line.indexOf(sign)
    const name = line.slice(0, at).trim()
    // Only the start: the rest of the line may be a secret.
    if (at < 1 || /\s/.test(name)) return line.trim().slice(0, 12)
    pairs.push([name, line.slice(at + 1).trim()])
  }
  return Object.fromEntries(pairs)
}

/** The form of a server, or `null` when a form cannot show all of it. */
export function serverFormOf(server: McpServer): ServerForm | null {
  const { name, command = "", args = [], env, url = "", headers } = server
  const transport = McpServerInput.safeParse(server).data?.transport
  if (!transport) return null
  const lines = (map: Record<string, string> = {}, sign: string) =>
    Object.entries(map)
      .map(([key, value]) => `${key}${sign}${value}`)
      .join("\n")
  const form = {
    name,
    transport,
    command,
    args: args.join("\n"),
    env: lines(env, "="),
    url,
    headers: lines(headers, ": "),
  }
  const back = readServerForm(form, server)
  const isWhole =
    "server" in back && canonicalJson(back.server) === canonicalJson(server)
  return isWhole ? form : null
}

/**
 * The same server with a placeholder for every credential that is written out,
 * or `null` when there is none.
 */
export function withoutCredentials(server: McpServer) {
  const there = placeholdersIn(canonicalJson(server))
  const { server: safe, variables } = stripMcpSecrets(server)
  // Every credential that is replaced gets a variable of its own.
  const added = variables.filter((name) => !there.includes(name))
  return added.length > 0 ? { server: safe, added } : null
}
