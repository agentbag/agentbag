import { z } from "zod"
import { AGENTS, type Agent } from "./agents.ts"

/*
 * A plugin is a program of somebody else that a coding agent downloads by
 * itself. A bag holds which plugins a person uses and where they come from,
 * never a file of them.
 */

/** The agents whose settings list plugins, which the tool writes. */
export const PLUGIN_AGENTS = ["claude", "copilot", "droid", "opencode"] as const
export type PluginAgent = (typeof PLUGIN_AGENTS)[number]

/** The agents in which a person adds a plugin, by a command or in the app. */
export const PLUGIN_BY_HAND_AGENTS = ["codex", "gemini", "cursor"] as const

export const isPluginAgent = (agent: string): agent is PluginAgent =>
  PLUGIN_AGENTS.some((each) => each === agent)

/** Every text here ends up in a settings file or in a command to copy. */
const Name = z.string().regex(/^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)
const Repository = z
  .string()
  .regex(
    /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9_.][A-Za-z0-9_.-]{0,99}$/
  )
const GitRef = z
  .string()
  .max(200)
  .regex(/^(?!.*\.\.)[A-Za-z0-9_][A-Za-z0-9_./-]*$/)
const NpmPackage = z
  .string()
  .max(214)
  .regex(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/)
/** One version. A range or `latest` would let the plugin change by itself. */
const NpmVersion = z
  .string()
  .max(100)
  .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/)

const LOCAL_HOST =
  /(?:^|\.)(?:localhost|local|localdomain|internal|intranet|lan|home|corp|arpa)$/i

/**
 * An address that anybody could open: https, a name that is not of a home or
 * office network, and no login, question or key in it.
 */
const GitAddress = z
  .string()
  .max(300)
  .regex(
    /^https:\/\/(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z][A-Za-z0-9-]*(?::\d{1,5})?(?:\/[A-Za-z0-9_.~-]+)+\/?$/
  )
  .refine((address) => !LOCAL_HOST.test(hostOf(address)), {
    error: "Not a public address",
  })

function hostOf(address: string): string {
  return /^https:\/\/([^/:]+)/.exec(address)?.[1] ?? ""
}

/** Where a plugin or its marketplace comes from. All of it is public. */
export const PluginSource = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("github"),
    repo: Repository,
    ref: GitRef.optional(),
  }),
  z.strictObject({
    type: z.literal("git"),
    url: GitAddress,
    ref: GitRef.optional(),
  }),
  z.strictObject({
    type: z.literal("npm"),
    package: NpmPackage,
    version: NpmVersion.optional(),
  }),
])
export type PluginSource = z.infer<typeof PluginSource>

/**
 * Stand in the agents' lists where a marketplace does, for plugins that are
 * from none.
 */
const RESERVED = ["builtin", "inline", "skills-dir", "synced"]
export const isReservedMarketplace = (name: string): boolean =>
  RESERVED.includes(name)

const fields = {
  /** As the marketplace calls it, or the npm package. */
  name: z.string().min(1).max(214),
  /** The name of the marketplace, whose place `source` is. */
  marketplace: Name.refine((name) => !isReservedMarketplace(name), {
    error: "The agents keep this name for themselves",
  }).optional(),
  source: PluginSource,
  /** Off keeps it in the bag, and the agents do not load it. */
  enabled: z.boolean(),
}

type Shape = {
  name: string
  marketplace?: string | undefined
  source: PluginSource
}

function isNamed({ name, marketplace, source }: Shape): boolean {
  if (source.type === "npm")
    return name === source.package && marketplace === undefined
  // Without a marketplace it is an extension, which is a repository.
  if (marketplace === undefined && source.type !== "github") return false
  return Name.safeParse(name).success
}
const NAME_FITS = {
  error: "The name does not fit where the plugin comes from",
}

/**
 * One plugin as it is read from a bag. The agents may be ones that this tool
 * does not know, and unknown keys next to the known ones are kept.
 */
export const Plugin = z
  .looseObject({ ...fields, agents: z.array(z.string()) })
  .refine(isNamed, NAME_FITS)
export type Plugin = z.infer<typeof Plugin>

/** One plugin as a person adds it: for agents that can take it. */
export const PluginInput = z
  .looseObject({
    ...fields,
    agents: z.array(z.enum(AGENTS)).min(1),
  })
  .refine(isNamed, NAME_FITS)
  .refine(
    (plugin) => {
      const fitting = agentsForPlugin(plugin)
      const { agents } = plugin
      return (
        new Set(agents).size === agents.length &&
        agents.every((agent) => fitting.includes(agent))
      )
    },
    { path: ["agents"], error: "Not every agent takes this kind of plugin" }
  )
export type PluginInput = z.infer<typeof PluginInput>

/** The agents that can take a plugin, by where it comes from. */
export function agentsForPlugin({
  marketplace,
  source,
}: Pick<Shape, "marketplace" | "source">): Agent[] {
  if (source.type === "npm") return ["opencode"]
  return marketplace === undefined
    ? ["gemini"]
    : ["claude", "codex", "copilot", "cursor", "droid"]
}

/** What the agents call it: `name@marketplace`, or its name alone. */
export function pluginId({
  name,
  marketplace,
}: Pick<Shape, "name" | "marketplace">): string {
  return marketplace === undefined ? name : `${name}@${marketplace}`
}

/** The file of a plugin in the bag, the same on every machine. */
export function pluginPath(plugin: Shape): string {
  const { source } = plugin
  const kind = plugin.marketplace === undefined ? source.type : "marketplace"
  const id =
    source.type === "github" && kind === "github"
      ? source.repo.toLowerCase()
      : pluginId(plugin)
  const slug = plugin.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 50)
    .replace(/^-|-$/g, "")
  return `plugins/${slug || "plugin"}-${shortHash(`${kind}:${id}`)}.json`
}

/**
 * Tells names apart that make the same slug. It has to work where the browser
 * has no Web Crypto, as on a self-hosted server without https. FNV-1a.
 */
function shortHash(text: string): string {
  let hash = 0x811c9dc5
  for (const byte of new TextEncoder().encode(text))
    hash = Math.imul(hash ^ byte, 0x01000193)
  return (hash >>> 0).toString(16).padStart(8, "0")
}

/** A git address on github.com is the repository there. */
export function plainSource(source: PluginSource): PluginSource {
  if (source.type !== "git") return source
  const repo =
    /^https:\/\/(?:www\.)?github\.com\/([^/]+\/[^/]+?)(?:\.git)?\/?$/i.exec(
      source.url
    )?.[1]
  const { ref } = source
  const { data } = PluginSource.safeParse({
    type: "github",
    repo,
    ...(ref === undefined ? {} : { ref }),
  })
  return data ?? source
}

/** The same text for the same place at the same version. */
export function sourceKey(from: PluginSource): string {
  const source = plainSource(from)
  if (source.type === "npm")
    return `npm ${source.package} ${source.version ?? ""}`
  const place =
    source.type === "github"
      ? source.repo.toLowerCase()
      : source.url.replace(/(?:\.git)?\/?$/, "")
  return `${source.type} ${place} ${source.ref ?? ""}`
}

export const isSameSource = (a: PluginSource, b: PluginSource): boolean =>
  sourceKey(a) === sourceKey(b)

/** Where to look at it before it is added. */
export function sourceAddress(source: PluginSource): string {
  if (source.type === "github") return `https://github.com/${source.repo}`
  return source.type === "git"
    ? source.url
    : `https://www.npmjs.com/package/${source.package}`
}

/**
 * The commands with which a person adds a plugin to an agent whose settings
 * the tool does not write. Empty for an agent that has none.
 */
export function pluginCommands(plugin: Shape, agent: string): string[] {
  const { source, marketplace } = plugin
  if (source.type === "npm") return []
  const ref = source.ref === undefined ? "" : ` --ref ${source.ref}`
  if (agent === "codex" && marketplace !== undefined) {
    const place = source.type === "github" ? source.repo : source.url
    return [
      `codex plugin marketplace add ${place}${ref}`,
      `codex plugin add ${pluginId(plugin)}`,
    ]
  }
  if (agent === "gemini" && marketplace === undefined)
    return [`gemini extensions install ${sourceAddress(source)}${ref}`]
  return []
}

/** The plugin in a file of the bag, `undefined` for one of another kind. */
export function readPlugin(text: string | undefined): Plugin | undefined {
  if (!text) return undefined
  try {
    return Plugin.safeParse(JSON.parse(text)).data
  } catch {
    return undefined
  }
}
