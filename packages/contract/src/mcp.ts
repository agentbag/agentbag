import { z } from "zod"
import {
  averageRun,
  looksGenerated,
  looksLikeFormat,
  scanText,
} from "./secret-text.ts"

/** Known values of a server's `transport`. */
export const MCP_TRANSPORTS = ["stdio", "http", "sse"] as const
export type McpTransport = (typeof MCP_TRANSPORTS)[number]

const fields = {
  name: z.string().regex(/^(?!-)[A-Za-z0-9_.-]{1,64}$/),
  command: z.string().min(1).optional(),
  args: z.array(z.string()).optional(),
  cwd: z.string().min(1).optional(),
  url: z.string().min(1).optional(),
  env: z.record(z.string(), z.string()).optional(),
  headers: z.record(z.string(), z.string()).optional(),
}

/** What a known transport needs. Of one we do not know we cannot say. */
function hasTarget(server: {
  transport: string
  command?: string | undefined
  url?: string | undefined
}): boolean {
  if (server.transport === "stdio") return server.command !== undefined
  const isKnown = MCP_TRANSPORTS.some((known) => known === server.transport)
  return !isKnown || server.url !== undefined
}
const NEEDS_TARGET = {
  error: "A stdio server needs a command, any other server a url",
}

/**
 * One MCP server as it is read from a bag. The values of `command`, `env`,
 * `headers`, `args`, `cwd` and the address are templates: `${NAME}` stands for a
 * variable that the user sets on each machine.
 *
 * The transport may be one this tool does not know, and unknown keys are kept,
 * so that a tool that edits a file and writes it back deletes nothing.
 */
export const McpServer = z
  .looseObject({ ...fields, transport: z.string() })
  .refine(hasTarget, NEEDS_TARGET)
export type McpServer = z.infer<typeof McpServer>

/**
 * One MCP server as it is written into a bag. Unknown keys are kept here too,
 * since they may come from a file that a later tool wrote.
 */
export const McpServerInput = z
  .looseObject({ ...fields, transport: z.enum(MCP_TRANSPORTS) })
  .refine(hasTarget, NEEDS_TARGET)
export type McpServerInput = z.infer<typeof McpServerInput>

const PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g

/** The names of the variables in a template, each once. */
export function placeholdersIn(template: string): string[] {
  const names = Array.from(template.matchAll(PLACEHOLDER), ([, name]) => name)
  return [...new Set(names.filter((name) => name !== undefined))]
}

/** Where a text stands, for the name of its placeholder and how it is read. */
type Place = {
  /** Names the placeholder of a secret that has no name of its own. */
  key: string
  /** Part of a command, where a value that looks random is a secret. */
  isArgument: boolean
  /** One word of a command line, where `$NAME` is a variable of the shell. */
  isInLine: boolean
}

// The pieces of a shell word that may hold a space or a separator.
const QUOTED = String.raw`"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\"[^"\\]*\\"|\\[\s\S]`
const WORD = new RegExp(String.raw`(?:${QUOTED}|\$\([^()]*\)|\S)+`, "g")
/** The settings of "a=1;b=2" and the separators between them. */
const SETTING = new RegExp(
  String.raw`(?:${QUOTED}|(?![;&,][\w.-]{1,40}=)[\s\S])+|[;&,]`,
  "g"
)
const URL_START = /^[a-z][a-z0-9+.-]*:\/\//i
const SHELL_REFERENCE = /^\$(?:\(|[A-Za-z_]\w*$)/

/**
 * Replaces every credential in a server's settings by a placeholder and leaves
 * the text around it. `variables` lists all the names the result needs, also
 * those that were there before, and `dropped` the keys that it could not carry
 * over because nothing is known about them.
 *
 * `taken` holds the names that the bag's other servers use for their variables.
 * The result does not depend on key order or on the secret values.
 */
export function stripMcpSecrets(
  raw: McpServer,
  taken: ReadonlySet<string> = new Set()
): { server: McpServer; variables: string[]; dropped: string[] } {
  const { name, transport, command, args, cwd, url, env, headers, ...rest } =
    McpServer.parse(raw)
  const used = new Set([
    ...taken,
    ...variablesOf({ command, args, cwd, url, env, headers }),
  ])
  const lastSuffix = new Map<string, number>()
  const isContainer = /(?:^|[\\/])(?:docker|podman)(?:\.exe)?$/i.test(
    command ?? ""
  )

  const placeholder = (key: string): string => {
    const base = variableName(name, key)
    let variable = base
    let n = lastSuffix.get(base) ?? 1
    while (used.has(variable)) variable = `${base}_${++n}`
    lastSuffix.set(base, n)
    used.add(variable)
    return `\${${variable}}`
  }

  /**
   * Strips a whole text. When a secret is left in a form that is not taken
   * apart, such as JSON, all of it is replaced.
   */
  const stripText = (
    text: string,
    key: string,
    isArgument: boolean,
    flag = ""
  ): string => {
    const place = {
      key: isArgument ? "secret" : key,
      isArgument,
      isInLine: false,
    }
    const stripped = stripPiece(text, flag, place, true)
    return holdsSecret(stripped) || holdsNamedCredential(stripped)
      ? placeholder(key)
      : stripped
  }

  /** `flag` is the word before the text, when that is a flag. */
  const stripPiece = (
    text: string,
    flag: string,
    place: Place,
    mayHoldWords: boolean
  ): string => {
    const value = isFlag(text) ? undefined : stripFlagValue(flag, text, place)
    if (value !== undefined) return value

    // "Header: value", where the value is everything that follows.
    const [, header = "", gap = "", content = ""] =
      /^([\w-]+)(:[ \t]*)([\s\S]+)$/.exec(text) ?? []
    if (content && isCredentialName(header))
      return header + gap + stripCredential(header, content, place)

    if (mayHoldWords && /\s/.test(text)) return stripLine(text, place)
    if (URL_START.test(text)) return stripUrl(text)
    if (!/[=;&,]/.test(text)) return stripBare(text, flag, place)
    return text.replace(SETTING, (part) => stripSetting(part, flag, place))
  }

  const stripLine = (text: string, place: Place): string => {
    let flag = ""
    return text.replace(WORD, (word) => {
      const before = flag
      flag = word.startsWith("-") ? word : ""
      const inside = { ...place, isInLine: true }
      return inQuotes(word, (piece, isQuoted) =>
        stripPiece(piece, before, inside, isQuoted)
      )
    })
  }

  /** "name=value", also behind other names: "--env=DB_PASSWORD=value". */
  const stripSetting = (part: string, flag: string, place: Place): string => {
    const label = /([\w.-]+)=(?=[^=])/y
    let start = 0
    let owner = flag
    for (;;) {
      const name = label.exec(part)?.[1]
      if (name === undefined || looksGenerated(name)) break
      start = label.lastIndex
      owner = name
      if (isCredentialName(name)) {
        let end = part.length
        while (end > start && ";,&".includes(part.charAt(end - 1))) end--
        return (
          part.slice(0, start) +
          inQuotes(part.slice(start, end), (text) =>
            stripCredential(name, text, place)
          ) +
          part.slice(end)
        )
      }
    }
    if (start === 0) return stripBare(part, flag, place)
    return (
      part.slice(0, start) +
      inQuotes(part.slice(start), (text, isQuoted) => {
        if (isQuoted) return stripPiece(text, owner, place, true)
        if (URL_START.test(text)) return stripUrl(text)
        return (
          stripFlagValue(owner, text, place) ?? stripBare(text, owner, place)
        )
      })
    )
  }

  /** A word that says nothing about itself. */
  const stripBare = (text: string, flag: string, place: Place): string => {
    const isSecret =
      looksLikeFormat(text) || (place.isArgument && looksGenerated(text))
    if (!isSecret) return text
    return placeholder(
      // A flag of one letter says too little.
      place.isArgument && /^(?:--)?[A-Za-z][\w.-]{2,}$/.test(flag)
        ? flag
        : place.key
    )
  }

  /** The value of something with a credential's name. */
  const stripCredential = (key: string, value: string, place: Place) => {
    if (place.isInLine && SHELL_REFERENCE.test(value)) return value
    if (isLiteralCredential(key, value))
      return (SCHEME.exec(value)?.[0] ?? "") + placeholder(key)
    return URL_START.test(value) && !/\s/.test(value) ? stripUrl(value) : value
  }

  /** `undefined` when the flag says nothing about its value. */
  const stripFlagValue = (
    flag: string,
    value: string,
    place: Place
  ): string | undefined => {
    if (!/^-[^=\s]*$/.test(flag)) return undefined
    if (/^(?:-u|--user|--proxy-user)$/.test(flag)) {
      const [, user = "", password = ""] =
        /^([^:\s/]+:)(?!\/\/)([\s\S]+)$/.exec(value) ?? []
      // Containers take numbers here: the ids of a user and a group.
      if (!password || /^\d+$/.test(password)) return undefined
      return isLiteral(password) ? user + placeholder("password") : value
    }
    if (flag === "-k") {
      const isPath = /^[.~/]|:\/\//.test(value) || /^\d+$/.test(value)
      const isFolder = value.includes("/") && !looksGenerated(value)
      if (isPath || isFolder) return undefined
      return isLiteral(value) ? placeholder("key") : value
    }
    if (
      !place.isInLine &&
      (flag === "--env" || (flag === "-e" && isContainer))
    ) {
      // An argument of its own, so the value goes on after a space.
      const [, label = "", text = ""] =
        /^([\w.-]+)=([\s\S]+)$/.exec(value) ?? []
      return text && isCredentialName(label)
        ? `${label}=${stripCredential(label, text, place)}`
        : undefined
    }
    return isCredentialName(flag)
      ? stripCredential(flag, value, place)
      : undefined
  }

  const stripUrl = (address: string): string => {
    const parts =
      /^([a-z][a-z0-9+.-]*:\/\/)(?:([^/?#]*)@)?([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#([\s\S]*))?$/i
    const [, scheme = "", login, host = "", path = "", query, fragment] =
      parts.exec(address) ?? []
    if (!scheme) return address
    return [
      scheme,
      login === undefined ? "" : `${stripLogin(login, scheme)}@`,
      host,
      /^file:/i.test(scheme) ? path : stripPath(path),
      query === undefined ? "" : `?${stripQuery(query)}`,
      fragment === undefined ? "" : `#${stripQuery(fragment)}`,
    ].join("")
  }

  const stripPath = (path: string): string =>
    path
      .split("/")
      .map((part) => (isKey(part) ? placeholder("url_key") : part))
      .join("/")

  const stripLogin = (login: string, scheme: string): string => {
    const colon = login.indexOf(":")
    const user = colon < 0 ? login : login.slice(0, colon)
    const password = colon < 0 ? "" : login.slice(colon + 1)
    // Over HTTP, a user without a password is a token.
    const userIsToken =
      isKey(user) ||
      (!password && /^(?:git\+)?http/i.test(scheme) && isLiteral(user))
    return (
      (userIsToken ? placeholder("user") : user) +
      (colon < 0 ? "" : ":") +
      (isLiteral(password) ? placeholder("password") : password)
    )
  }

  const stripQuery = (query: string): string =>
    query.split("&").map(stripParameter).join("&")

  const stripParameter = (parameter: string): string => {
    const [, key, value = ""] =
      /^([\w.%[\]-]+)=([\s\S]*)$/.exec(parameter) ?? []
    if (key === undefined)
      return hidesKey(parameter) ? placeholder("query") : parameter
    // Azure's functions take their key as "code".
    const isCredential =
      key.toLowerCase() === "code"
        ? isLiteral(value)
        : isCredentialName(key) && isLiteralCredential(key, value)
    if (isCredential)
      return `${key}=${SCHEME.exec(value)?.[0] ?? ""}${placeholder(key)}`
    return `${key}=${hidesKey(value) ? placeholder(key) : value}`
  }

  /** A setting that has a name: a variable or a header. */
  const stripNamed = (key: string, value: string): string => {
    if (isCredentialName(key) && isLiteralCredential(key, value))
      return (SCHEME.exec(value)?.[0] ?? "") + placeholder(key)
    // An address with a key in its path, such as a webhook, is a secret itself.
    const path = /^[a-z][a-z0-9+.-]*:\/\/[^/?#\s]*([^?#\s]*)/i.exec(value)?.[1]
    if (path?.split("/").some(isKey)) return placeholder(key)
    return stripText(value, key, false)
  }

  const stripMap = (map: Record<string, string>): Record<string, string> =>
    Object.fromEntries(
      Object.entries(map)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, value]) => [key, stripNamed(key, value)])
    )

  const server: McpServer = { name, transport }
  if (command !== undefined)
    server.command = stripText(command, "command", true)
  if (env && Object.keys(env).length > 0) server.env = stripMap(env)
  if (headers && Object.keys(headers).length > 0)
    server.headers = stripMap(headers)
  if (args && args.length > 0)
    server.args = args.map((arg, i) => {
      const before = args[i - 1] ?? ""
      return stripText(
        arg,
        "secret",
        true,
        before.startsWith("-") ? before : ""
      )
    })
  if (cwd !== undefined) server.cwd = stripText(cwd, "cwd", false)
  if (url !== undefined) server.url = stripText(url, "url", false)
  return {
    server,
    variables: variablesOf(server),
    dropped: Object.keys(rest)
      .filter((key) => rest[key] !== undefined)
      .sort(),
  }
}

function variablesOf(server: {
  command?: string | undefined
  args?: string[] | undefined
  cwd?: string | undefined
  url?: string | undefined
  env?: Record<string, string> | undefined
  headers?: Record<string, string> | undefined
}): string[] {
  const templates = [
    server.command ?? "",
    ...Object.values(server.env ?? {}),
    ...Object.values(server.headers ?? {}),
    ...(server.args ?? []),
    server.cwd ?? "",
    server.url ?? "",
  ]
  return [...new Set(templates.flatMap(placeholdersIn))]
}

/** Applies `strip` to a word without the quotes around it, and keeps them. */
function inQuotes(
  word: string,
  strip: (text: string, isQuoted: boolean) => string
): string {
  const [, open, inside] =
    /^(")((?:\\[\s\S]|[^"\\])*)"$/.exec(word) ??
    /^(')([^']*)'$/.exec(word) ??
    /^(\\")([^"\\]*)\\"$/.exec(word) ??
    []
  return open === undefined || inside === undefined
    ? strip(word, false)
    : open + strip(inside, true) + open
}

/**
 * Whether a word is a flag or an operator of the shell, so not the value of the
 * flag before it. A key may start with a hyphen too, but does not read as one.
 */
function isFlag(word: string): boolean {
  if (/^(?:-|--|--[A-Za-z].*|[|&;<>()]+)$/s.test(word)) return true
  if (!/^-[A-Za-z]/.test(word)) return false
  const numbers = word.match(/\d+/g) ?? []
  return word.length <= 4 || (numbers.length <= 1 && averageRun(word) >= 3)
}

/** `<SERVER>_<KEY>`, as a name every shell accepts. */
export function variableName(server: string, key: string): string {
  const name = `${snakeCase(server) || "MCP"}_${snakeCase(key) || "VALUE"}`
  return /^\d/.test(name) ? `_${name}` : name
}

function snakeCase(text: string): string {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .toUpperCase()
}

// Words may be glued to the one before them, as in PGPASSWORD.
const CREDENTIAL_WORD =
  /^(?:.*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|AUTH|AUTHORIZATION|CREDENTIAL|CRED)S?|.*(?<!COM|BY)PASS|PWD|PAT|COOKIE|SIG|SIGNATURE|BEARER|SESSION)$/
/** Names of a number that is a setting, such as MAX_TOKENS=4096. */
const COUNT_NAME = /(?:KEYS|TOKENS|TIMEOUT|TTL|LIMIT|SIZE|COUNT|SECONDS|_PORT)$/
const SCHEME = /^(?:Bearer|Basic|Token)\s+/i

function isCredentialName(name: string): boolean {
  return snakeCase(name)
    .split("_")
    .some((word) => CREDENTIAL_WORD.test(word))
}

function isLiteralCredential(name: string, value: string): boolean {
  if (/^(?:true|false)$/i.test(value)) return false
  if (/^\d+$/.test(value) && COUNT_NAME.test(snakeCase(name))) return false
  return isLiteral(value.replace(SCHEME, ""))
}

/** Whether there is text of its own in a value, not only placeholders. */
function isLiteral(value: string): boolean {
  const text = value.replace(PLACEHOLDER, "\0")
  if (text === value) return value.trim() !== ""
  // In "sid=${SID}" the name is no secret, nor are the words of an address.
  const own = text.replace(/(?<![\w.-])[\w.-]+=(?=\0)/g, "")
  return (own.includes("://") ? /[A-Za-z0-9]{8}/ : /[A-Za-z0-9]{4}/).test(own)
}

function holdsSecret(text: string): boolean {
  return scanText(text).length > 0
}

/** A key of any kind that is one part of an address. */
function isKey(part: string): boolean {
  return looksGenerated(part) || looksLikeFormat(part)
}

function hidesKey(text: string): boolean {
  return holdsSecret(text) || text.split(/[^\w.~%+=-]+/).some(looksGenerated)
}

// The value is only looked at, so that a name inside it is found as well. Its
// start is enough to tell whether it is a literal.
const NAMED_VALUE =
  /(?<![\w.-])([\w.-]+)\\?["']?\s*[=:]\s*(?=\\?["']?(?:(?:Bearer|Basic|Token)\s+)?((?:\$\{[A-Za-z_]\w{0,63}\}|[^\s;&,'"}]){1,64}))/gi

/** Finds a credential inside JSON, a connection string or a command line. */
function holdsNamedCredential(value: string): boolean {
  const isLine = /\s/.test(value)
  return Array.from(value.matchAll(NAMED_VALUE)).some(
    ([, name = "", text = ""]) =>
      isCredentialName(name) &&
      isLiteralCredential(name, text) &&
      !(isLine && SHELL_REFERENCE.test(text))
  )
}
