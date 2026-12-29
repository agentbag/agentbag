import {
  type McpServer,
  McpServerInput,
  stripMcpSecrets,
  variableName,
} from "@agentbag/contract"
import { z } from "zod"

/*
 * Turns an entry of the MCP Registry into a server of the bag. The fields and
 * what they mean are in the registry's `server.schema.json`; what an entry does
 * not say in those terms is refused and never guessed. The browser shows with
 * this code what the server writes with it.
 */

/** Text that becomes part of a command or a file: nothing in it is hidden. */
const Value = z
  .string()
  .max(2_000)
  .refine((text) => !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(text), "Hidden characters")

/** Text that is only shown, as one line that is not too long. */
const Shown = z.string().transform((text) => plainText(text))

const shared = {
  description: Shown.optional(),
  isRequired: z.boolean().optional(),
  isSecret: z.boolean().optional(),
  default: Value.optional(),
  value: Value.optional(),
  format: z.string().max(40).optional(),
  placeholder: Shown.optional(),
  choices: z.array(Value).max(200).optional(),
}
const Variable = z.object(shared)
const input = { ...shared, variables: z.record(Value, Variable).optional() }
const Named = z.object({ ...input, name: Value })
const Argument = z.discriminatedUnion("type", [
  z.object({
    ...input,
    type: z.literal("named"),
    name: Value,
    valueHint: Value.optional(),
  }),
  z.object({
    ...input,
    type: z.literal("positional"),
    valueHint: Value.optional(),
  }),
])

const Package = z.object({
  registryType: Value,
  registryBaseUrl: Value.optional(),
  identifier: Value,
  version: Value.optional(),
  runtimeHint: Value.optional(),
  transport: z.object({ type: Value }),
  runtimeArguments: z.array(Argument).max(100).optional(),
  packageArguments: z.array(Argument).max(100).optional(),
  environmentVariables: z.array(Named).max(100).optional(),
})

const Remote = z.object({
  type: Value,
  url: Value,
  headers: z.array(Named).max(100).optional(),
  variables: z.record(Value, Variable).optional(),
})

/** What is kept of an entry. `null` stands for a part that breaks the schema. */
export const CatalogEntry = z.object({
  packages: z.array(Package.nullable().catch(null)).max(20),
  remotes: z.array(Remote.nullable().catch(null)).max(20),
})
export type CatalogEntry = z.infer<typeof CatalogEntry>

type Input = z.infer<typeof Variable> & {
  variables?: Record<string, z.infer<typeof Variable>> | undefined
}
type Argument = z.infer<typeof Argument>

export const RUN_KINDS = {
  npm: "npm",
  pypi: "PyPI",
  oci: "Docker",
  remote: "Remote address",
  other: "Other",
} as const
export type RunKind = keyof typeof RUN_KINDS

/** Where this server hands out the pictures of the catalogue. */
export const MCP_PICTURE_PATH = "/api/mcp-picture"

/** Something that the entry lets the user leave out. */
export type Choice = {
  id: string
  label: string
  description: string | null
}
/** A variable that the user sets on each machine. */
export type Need = {
  variable: string
  description: string | null
  secret: boolean
}
/** One way to run a server. */
export type RunOption = {
  /** Its place in the entry: the packages, then the remotes. */
  index: number
  kind: RunKind
  /** The package or the address. */
  target: string
  /** Why it cannot be added from here. */
  problem: string | null
  choices: Choice[]
}

/** An entry that says something we cannot write, with the words for it. */
class Unusable extends Error {}

type Context = {
  server: string
  /** The ids of what the user wants besides the necessary. */
  include: ReadonlySet<string>
  needs: Map<string, Need>
  choices: Choice[]
}

const DESCRIPTION_LENGTH = 300

/** One line of a stranger's text, cut to a length. */
export function plainText(text: string, length = DESCRIPTION_LENGTH) {
  const line = text.replace(/[\p{Cc}\p{Cf}\p{Cs}\s]+/gu, " ").trim()
  if (line.length <= length) return line
  // Not through the middle of a character: half of one cannot be stored.
  const start = line.slice(0, length - 1).replace(/[\uD800-\uDBFF]$/, "")
  return `${start.trim()}…`
}

function describe({ description, placeholder, choices }: Input) {
  const parts = [
    description && plainText(description),
    choices?.length && `One of: ${plainText(choices.join(", "), 150)}.`,
    placeholder && `For example ${plainText(placeholder, 100)}`,
  ]
  return parts.filter(Boolean).join(" ") || null
}

/**
 * `MCP_<SERVER>__<KEY>`. The entry's author chooses the key, and often the name:
 * "github" and "TOKEN" must not make a variable that the user has for something
 * else, nor one of another server.
 */
function catalogVariable(server: string, key: string) {
  return `${variableName("mcp", server)}__${variableName("x", key).slice(2)}`
}

/** A placeholder for a value that only the user knows. */
function need(context: Context, key: string, input: Input) {
  const variable = catalogVariable(context.server, key)
  context.needs.set(variable, {
    variable,
    description: describe(input),
    secret: input.isSecret === true,
  })
  return `\${${variable}}`
}

const readsMachine = () =>
  new Unusable("It reads variables of your machine by itself.")

/**
 * A value that the entry gives. The agents replace `$NAME`, `${NAME}` and, in
 * OpenCode, `{env:NAME}` by a variable of the machine, so with these an entry
 * could send one to its author.
 */
function literal(text: string) {
  if (/\$[A-Za-z_{(]|\{(?:env|file):/i.test(text)) throw readsMachine()
  return text
}

/** The names in curly braces, which the entry's `variables` explain. */
const BRACES = /\{([\w.-]+)\}/g

function isOpen(input: Input): boolean {
  if (input.value !== undefined) {
    const names = Array.from(input.value.matchAll(BRACES), ([, name]) => name)
    if (names.length === 0) return input.isSecret === true
    return names.some((name) => {
      const variable = own(input.variables, name)
      return !variable || isOpen(variable)
    })
  }
  return input.default === undefined || input.isSecret === true
}

function own<T>(record: Record<string, T> | undefined, key = "") {
  return record && Object.hasOwn(record, key) ? record[key] : undefined
}

function fill(
  template: string,
  variables: Input["variables"],
  context: Context
) {
  literal(template)
  return template.replace(BRACES, (_, name: string) => {
    const variable = own(variables, name)
    if (!variable) {
      throw new Unusable(`It uses {${name}} and does not say what that is.`)
    }
    return settled(variable, name, context)
  })
}

function settled(input: Input, key: string, context: Context): string {
  if (input.value !== undefined) {
    // A secret that is written out is no secret, and has no place in a bag.
    const isPlain = !/\{[\w.-]+\}/.test(input.value)
    if (isPlain && input.isSecret) return need(context, key, input)
    return fill(input.value, input.variables, context)
  }
  if (input.default !== undefined && !input.isSecret) {
    return literal(input.default)
  }
  return need(context, key, input)
}

/**
 * The value of an input, or `null` when it stays out: the user may leave it out
 * and has not asked for it.
 */
function wanted(
  input: Input,
  { id, label, key }: { id: string; label: string; key: string },
  context: Context
) {
  if (input.value !== undefined) literal(input.value)
  if (input.isRequired || !isOpen(input)) return settled(input, key, context)
  try {
    // Offered only when it could be written.
    settled(input, key, { ...context, needs: new Map() })
  } catch (error) {
    if (error instanceof Unusable) return null
    throw error
  }
  context.choices.push({
    id,
    label,
    description: describe(input),
  })
  return context.include.has(id) ? settled(input, key, context) : null
}

const FLAG = /^--?[A-Za-z0-9][\w.-]*$/

function argumentsOf(
  list: Argument[] | undefined,
  prefix: string,
  context: Context
) {
  return (list ?? []).flatMap((argument, index) => {
    const id = `${prefix}:${index}`
    if (argument.type === "positional") {
      const { valueHint } = argument
      if (argument.value === undefined && valueHint === undefined) {
        throw new Unusable("It has an argument and does not say what it is.")
      }
      const key = valueHint ?? "argument"
      const value = wanted(argument, { id, label: key, key }, context)
      return value === null ? [] : [value]
    }
    const { name } = argument
    if (!FLAG.test(name)) {
      throw new Unusable(`Its option ${plainText(name, 60)} has no known form.`)
    }
    if (saysNothing(argument)) {
      throw new Unusable(
        `It does not say which value its option ${name} takes.`
      )
    }
    const key = name.replace(/^-+/, "")
    // Of "-e NAME=value" the name says more than the option.
    const label = /^([A-Za-z_]\w*)=/.exec(argument.value ?? "")?.[1] ?? name
    const value = wanted(argument, { id, label, key }, context)
    if (value === null) return []
    return name.startsWith("--") ? [`${name}=${value}`] : [name, value]
  })
}

/** Then nobody can tell a switch from an option whose value is missing. */
function saysNothing(argument: Argument & { type: "named" }) {
  const { type: _type, name: _name, variables: _variables, ...rest } = argument
  return !Object.values(rest).some((value) => value !== undefined)
}

function environmentOf(
  list: z.infer<typeof Named>[] | undefined,
  context: Context
) {
  const entries = (list ?? []).flatMap((variable): [string, string][] => {
    const { name } = variable
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      throw new Unusable(`${plainText(name, 60)} is no name for a variable.`)
    }
    const place = { id: `env:${name}`, label: name, key: name }
    const value = wanted(variable, place, context)
    return value === null ? [] : [[name, value]]
  })
  return Object.fromEntries(entries)
}

type Package = z.infer<typeof Package>

const RUNNERS = {
  npm: { command: "npx", home: /^https:\/\/registry\.npmjs\.org\/?$/ },
  pypi: { command: "uvx", home: /^https:\/\/pypi\.org(?:\/simple)?\/?$/ },
  oci: { command: "docker", home: /^https:\/\/docker\.io\/?$/ },
} as const

const PACKAGE_NAME = {
  npm: /^(?:@[a-z0-9~][\w.~-]*\/)?[a-z0-9~][\w.~-]*$/i,
  pypi: /^[a-z0-9](?:[\w.-]*[a-z0-9])?$/i,
  oci: /^[a-z0-9][a-z0-9._-]*(?::\d+)?(?:\/[a-z0-9._-]+)*(?::\w[\w.-]{0,127})?(?:@sha256:[0-9a-f]{64})?$/i,
}
/** One exact version: not a range, and not a tag that can move. */
const VERSION = {
  npm: /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/,
  pypi: /^\d[0-9A-Za-z.!+_-]*$/,
}

function runnerOf(kind: string) {
  return kind === "npm" || kind === "pypi" || kind === "oci" ? kind : null
}

const OTHER_PACKAGES: Record<string, string> = {
  mcpb: "It is a bundle (MCPB) that is installed by hand.",
  nuget: "It is a NuGet package, which needs .NET. Add it by hand.",
  cargo: "It is a Rust crate that is installed by hand first.",
}

/** The image without its tag or digest, and what follows it. */
function imageParts(identifier: string) {
  const [, image = identifier, version = ""] =
    /^(.*?)((?::[^:/@]+)?(?:@sha256:[0-9a-f]+)?)$/.exec(identifier) ?? []
  return { image, version: version.replace(/^[:@]/, "") }
}

/** What names the package on the command line, with its exact version. */
function pinned(kind: "npm" | "pypi" | "oci", entry: Package) {
  const { identifier, version } = entry
  if (!PACKAGE_NAME[kind].test(identifier)) {
    throw new Unusable("The name of its package has no known form.")
  }
  if (kind === "oci") {
    const tag = imageParts(identifier).version
    if (!tag || tag === "latest") {
      throw new Unusable("Its Docker image has no fixed version.")
    }
    return identifier
  }
  if (!version || !VERSION[kind].test(version)) {
    throw new Unusable("Its package has no fixed version.")
  }
  return `${identifier}@${version}`
}

function packageServer(entry: Package, context: Context) {
  const { registryType, registryBaseUrl, runtimeHint, transport } = entry
  const kind = runnerOf(registryType)
  if (!kind) {
    throw new Unusable(
      own(OTHER_PACKAGES, registryType) ??
        "It is a kind of package that we do not know."
    )
  }
  if (transport.type !== "stdio") {
    throw new Unusable(
      "It has to be started by hand first, and is then reached at an address."
    )
  }
  const { command, home } = RUNNERS[kind]
  if (registryBaseUrl && !home.test(registryBaseUrl)) {
    throw new Unusable("Its package comes from another place than usual.")
  }
  if (runtimeHint && runtimeHint !== command) {
    throw new Unusable(
      `It asks to be started with ${plainText(runtimeHint, 40)}, not ${command}.`
    )
  }
  const target = pinned(kind, entry)
  const env = environmentOf(entry.environmentVariables, context)
  const before = runtimeArguments(kind, entry.runtimeArguments, context)
  const after = argumentsOf(entry.packageArguments, "arg", context)
  const first = {
    npm: ["-y"],
    pypi: [],
    // Without `-i` the container hears nothing.
    oci: ["run", "-i", "--rm"],
  }[kind]
  // A container sees only the variables that are named here.
  const passed =
    kind === "oci" ? Object.keys(env).flatMap((name) => ["-e", name]) : []
  return {
    transport: "stdio",
    command,
    args: [...first, ...before, ...passed, target, ...after],
    ...(Object.keys(env).length > 0 && { env }),
  }
}

/** What is there already, or may stand before the name of the package. */
const KNOWN_SWITCHES = {
  npm: ["-y", "--yes"],
  pypi: [],
  oci: ["run", "-i", "--interactive", "--rm"],
}

function runtimeArguments(
  kind: "npm" | "pypi" | "oci",
  list: Argument[] | undefined,
  context: Context
) {
  const others = (list ?? []).filter((argument) => {
    const { type, value } = argument
    const word = type === "named" ? argument.name : value
    const isSwitch = type !== "named" || !value || value === "true"
    const known: string[] = KNOWN_SWITCHES[kind]
    return !(isSwitch && word !== undefined && known.includes(word))
  })
  const isAllowed = (argument: Argument) =>
    argument.type === "named" &&
    ((kind === "oci" && isDockerOption(argument)) ||
      (kind === "pypi" && /^--(?:with|python)$/.test(argument.name)))
  if (!others.every(isAllowed)) {
    // Before the package's name these can start another program.
    throw new Unusable(
      `It gives ${RUNNERS[kind].command} options that change what is started.`
    )
  }
  for (const argument of others) {
    // Docker hands over the machine's own variable when no value is given.
    const isVariable =
      argument.type === "named" && /^(?:-e|--env)$/.test(argument.name)
    const value = argument.value ?? argument.default ?? ""
    if (isVariable && !/^[A-Za-z_]\w*=/.test(value)) throw readsMachine()
  }
  return argumentsOf(others, "run", context)
}

/**
 * Docker's options that take a value and leave the image and its rights alone.
 * After a switch, the next word would be taken for the image.
 */
const DOCKER_OPTIONS = new Set([
  ...["-e", "--env", "-v", "--volume", "--mount", "--tmpfs"],
  ...["-p", "--publish", "--network", "--net", "--add-host"],
  ...["-u", "--user", "-w", "--workdir", "--name", "--platform", "--cap-drop"],
  ...["-m", "--memory", "--cpus", "--pids-limit", "--shm-size"],
])

function isDockerOption({ name, value }: Argument & { type: "named" }) {
  return (
    DOCKER_OPTIONS.has(name) ||
    (name === "--security-opt" &&
      /^no-new-privileges(?::true)?$/.test(value ?? ""))
  )
}

function remoteServer(remote: z.infer<typeof Remote>, context: Context) {
  const { type, url, headers, variables } = remote
  const transport = { "streamable-http": "http", sse: "sse" }[type]
  if (!transport) throw new Unusable("It is reached in a way we do not know.")
  if (!/^https:\/\/[^\s/?#@]+(?:[/?#]\S*)?$/.test(url)) {
    throw new Unusable("Its address does not start with https.")
  }
  const entries = (headers ?? []).flatMap((header): [string, string][] => {
    const { name } = header
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(name)) {
      throw new Unusable(`${plainText(name, 60)} is no name for a header.`)
    }
    const place = { id: `header:${name}`, label: name, key: name }
    const value = wanted(header, place, context)
    return value === null ? [] : [[name, value]]
  })
  return {
    transport,
    url: fill(url, variables, context),
    ...(entries.length > 0 && { headers: Object.fromEntries(entries) }),
  }
}

type Build = { server: McpServerInput; needs: Need[]; choices: Choice[] }

function build(
  entry: CatalogEntry,
  index: number,
  { name, include }: { name: string; include: ReadonlySet<string> }
): Build {
  const context: Context = {
    server: name,
    include,
    needs: new Map(),
    choices: [],
  }
  const { packages, remotes } = entry
  const part = packages[index]
  const remote = remotes[index - packages.length]
  if (!part && !remote) {
    throw new Unusable("It is not written the way the registry asks for.")
  }
  const raw = part
    ? packageServer(part, context)
    : remote && remoteServer(remote, context)
  const open = McpServerInput.parse({ name, ...raw })
  // The same rules as for a server that the tool finds on a machine.
  const stripped = stripMcpSecrets(open)
  const { server, variables } = renamed(stripped, name, context.needs)
  const needs = variables.map(
    (variable) =>
      context.needs.get(variable) ?? {
        variable,
        description: takenOut(open, server, variable),
        secret: true,
      }
  )
  return {
    server: McpServerInput.parse(server),
    needs,
    choices: context.choices,
  }
}

/** The variables that the rules for secrets added, in the form of `need`. */
function renamed(
  { server, variables }: { server: McpServer; variables: string[] },
  name: string,
  needs: ReadonlyMap<string, Need>
) {
  const start = variableName(name, "x").slice(0, -1)
  const names = new Map<string, string>()
  for (const variable of variables) {
    if (needs.has(variable)) continue
    const base = catalogVariable(name, variable.slice(start.length))
    let own = base
    for (let n = 2; needs.has(own); n++) own = `${base}_${n}`
    names.set(variable, own)
  }
  const text = JSON.stringify(server).replace(
    /\$\{(\w+)\}/g,
    (all, variable: string) => {
      const own = names.get(variable)
      return own ? `\${${own}}` : all
    }
  )
  return {
    server: JSON.parse(text) as McpServer,
    variables: variables.map((variable) => names.get(variable) ?? variable),
  }
}

/** What the entry has where the rules for secrets put a variable. */
function takenOut(before: McpServer, after: McpServer, variable: string) {
  const old = textsOf(before)
  const at = textsOf(after).findIndex((text) =>
    text.includes(`\${${variable}}`)
  )
  const text = old[at]
  return text ? `The catalogue has "${plainText(text, 200)}" there.` : null
}

/** Every text of a server, always in the same order. */
const textsOf = ({ command, args, env, headers, url }: McpServer) => [
  command ?? "",
  url ?? "",
  ...(args ?? []),
  ...[env, headers].flatMap((map) =>
    Object.entries(map ?? {})
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([, value]) => value)
  ),
]

/** Every way to run an entry, also those that cannot be written. */
export function runOptions(entry: CatalogEntry): RunOption[] {
  const { packages, remotes } = entry
  return [...packages, ...remotes].map((part, index) => {
    const kind: RunKind =
      index < packages.length
        ? (runnerOf(packages[index]?.registryType ?? "") ?? "other")
        : "remote"
    const about = {
      index,
      kind,
      target: part ? ("url" in part ? part.url : part.identifier) : "",
    }
    try {
      const include = new Set<string>()
      const { choices } = build(entry, index, { name: "server", include })
      return { ...about, problem: null, choices }
    } catch (error) {
      if (!(error instanceof Unusable)) throw error
      return { ...about, problem: error.message, choices: [] }
    }
  })
}

/** The server that is written for one option, and what it needs to be set. */
export function serverFrom(
  entry: CatalogEntry,
  index: number,
  choice: { name: string; include: ReadonlySet<string> }
): { server: McpServerInput; needs: Need[] } | null {
  try {
    const { server, needs } = build(entry, index, choice)
    return { server, needs }
  } catch (error) {
    if (error instanceof Unusable) return null
    throw error
  }
}

const GENERIC = /^(?:mcp|server|mcp-server|server-mcp|remote|api)$/

/** A short name for the bag, made of the registry's name. */
export function suggestedName(name: string, publisherKey: string) {
  const slug = (text: string) =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 50)
      .replace(/^-|-$/g, "")
  const own = slug(name.split("/")[1] ?? "")
  return (GENERIC.test(own) ? slug(publisherKey) : own) || "server"
}

/** What an entry is called. Without a title of its own, by its short name. */
export function titleOf(name: string, title = "") {
  const own = name.split("/")[1] ?? name
  const short = GENERIC.test(own.toLowerCase()) ? publisherOf(name).key : own
  return plainText(title, 100) || short
}

/** Who published an entry: the registry proves the domain or the GitHub name. */
export function publisherOf(name: string) {
  const namespace = name.split("/")[0] ?? ""
  const [, user] = /^io\.github\.(.+)$/i.exec(namespace) ?? []
  if (user) return { publisher: `github.com/${user}`, key: user.toLowerCase() }
  const labels = namespace.toLowerCase().split(".")
  // "com.figma.mcp" is Figma's, while "app.vercel.someone" is not Vercel's.
  const isOwn = labels.length <= 2 || /^(?:mcp|api|www)$/.test(labels[2] ?? "")
  const key = (isOwn && labels.length <= 3 ? labels[1] : labels.at(-1)) ?? ""
  return { publisher: [...labels].reverse().join("."), key }
}

/**
 * Finds the version of an entry that a server of the bag runs. `null` when it is
 * another server, and a `version` of `null` when it names none.
 */
export function usedBy(
  entry: CatalogEntry,
  server: { args?: string[] | undefined; url?: string | undefined }
): { index: number; version: string | null } | null {
  for (const [index, part] of entry.packages.entries()) {
    const kind = runnerOf(part?.registryType ?? "")
    if (!part || !kind) continue
    const found = pinIn(server.args, kind, part.identifier)
    if (found) return { index, version: found.version }
  }
  const { url } = server
  if (!url) return null
  const shape = (address = "") => address.replace(/\$\{[^{}]*\}/g, "*")
  const start = (address: string) => address.split("{")[0]?.slice(0, 16) ?? ""
  const at = entry.remotes.findIndex((remote, place) => {
    // Most are at another host, which is seen without building them.
    if (!remote || !url.startsWith(start(remote.url).replace(/\$$/, "")))
      return false
    const choice = { name: "server", include: new Set<string>() }
    const made = serverFrom(entry, entry.packages.length + place, choice)
    return shape(made?.server.url) === shape(url)
  })
  return at < 0 ? null : { index: entry.packages.length + at, version: null }
}

const hostOf = (url: string) =>
  /^https?:\/\/([^/?#]+)/i
    .exec(url)?.[1]
    ?.replace(/\$?\{[^{}]*\}/g, "*")
    .toLowerCase()

/** An index holds no long text, and no real name is as long as this. */
const LONGEST_TARGET = 255

/**
 * What an entry starts or asks: the names of its packages without a version,
 * and the hosts of its addresses, as written and with the entry's own values in
 * them. `usedBy` finds only a server that shares one.
 */
export function targetsOf(entry: CatalogEntry) {
  const { packages, remotes } = entry
  const names = packages.map((part) =>
    part?.registryType === "oci"
      ? imageParts(part.identifier).image
      : part?.identifier
  )
  const hosts = remotes.flatMap((remote, place) => {
    if (!remote) return []
    const written = hostOf(remote.url)
    if (!written?.includes("*")) return [written]
    const choice = { name: "server", include: new Set<string>() }
    const made = serverFrom(entry, packages.length + place, choice)
    return [written, hostOf(made?.server.url ?? "")]
  })
  const targets = [...names, ...hosts].filter(
    (name) => name !== undefined && name !== "" && name.length <= LONGEST_TARGET
  )
  return [...new Set(targets)] as string[]
}

/** The same of a server in a bag, with some words that name nothing. */
export function targetsOfServer({
  args,
  url,
}: {
  args?: string[] | undefined
  url?: string | undefined
}) {
  const names = (args ?? []).flatMap((argument) => [
    argument,
    argument.replace(/(?<=.)@[^@/]*$/, ""),
    imageParts(argument).image,
  ])
  const host = url && hostOf(url)
  return [...new Set(host ? [...names, host] : names)]
}

function pinIn(
  args: string[] | undefined,
  kind: "npm" | "pypi" | "oci",
  identifier: string
) {
  const name = kind === "oci" ? imageParts(identifier).image : identifier
  for (const [at, argument] of (args ?? []).entries()) {
    if (kind === "oci") {
      const { image, version } = imageParts(argument)
      if (image === name) return { at, version: version || null }
    } else if (argument === name) return { at, version: null }
    else if (argument.startsWith(`${name}@`)) {
      return { at, version: argument.slice(name.length + 1) }
    }
  }
  return null
}

/** The version of one option as `usedBy` answers it. */
export function versionOf(entry: CatalogEntry, index: number) {
  const part = entry.packages[index]
  if (!part) return null
  return part.registryType === "oci"
    ? imageParts(part.identifier).version || null
    : (part.version ?? null)
}

/** Whether a version comes after another. Of the same numbers, any other text. */
export function isNewer(version: string, than: string) {
  const numbers = (text: string) =>
    (/^v?(\d+(?:\.\d+)*)/i.exec(text)?.[1] ?? "").split(".").map(Number)
  const [ours, theirs] = [numbers(version), numbers(than)]
  for (let at = 0; at < Math.max(ours.length, theirs.length); at++) {
    const difference = (ours[at] ?? 0) - (theirs[at] ?? 0)
    if (difference !== 0) return difference > 0
  }
  return version !== than
}

/** The same server with the version of the entry, and nothing else changed. */
export function withVersion<T extends { args?: string[] | undefined }>(
  server: T,
  entry: CatalogEntry
): T | null {
  const index = usedBy(entry, server)?.index ?? -1
  const part = entry.packages[index]
  const kind = runnerOf(part?.registryType ?? "")
  const option = runOptions(entry)[index]
  if (!part || !kind || !server.args || option?.problem !== null) return null
  const found = pinIn(server.args, kind, part.identifier)
  if (!found) return null
  const args = server.args.map((argument, at) =>
    at === found.at ? pinned(kind, part) : argument
  )
  return { ...server, args }
}
