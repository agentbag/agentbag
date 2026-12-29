import { existsSync } from "node:fs"
import { join } from "node:path"
import {
  type Agent,
  isPluginAgent,
  isReservedMarketplace,
  isSameSource,
  type Plugin,
  type PluginAgent,
  PluginSource,
  plainSource,
  pluginId,
  pluginPath,
} from "@agentbag/contract"
import { Refused } from "../disk.ts"
import type { Home } from "../home.ts"
import {
  editJson,
  isObject,
  type JsonObject,
  parseJson,
  valueAt,
} from "../json-edit.ts"
import type { Note } from "../state.ts"
import type { SettingsFile } from "./settings.ts"

/** Why a plugin cannot go into the bag. */
export type Problem = Pick<Note, "why"> & { kind: "held" | "skipped" }

/** One plugin as an agent's settings list it. */
export type Listed = {
  /** What the agent calls it. */
  key: string
  /** Its file in the bag. */
  path: string
  name: string
  marketplace?: string
  /** Anything but yes or no is a form that we do not know. */
  isOn: boolean | undefined
  /** Not there when the settings do not say where it comes from. */
  source?: PluginSource | undefined
  problem?: Problem | undefined
}

/** How one agent's settings hold the list of its plugins. */
export type PluginList = {
  file: SettingsFile
  /** `null` when the file has no such list. */
  read: (settings: JsonObject) => Listed[] | null
  /** Whether the agent has a plugin that is off in its list at all. */
  hasOff: boolean
  /**
   * `isOurs`: we have added the marketplace that the settings name, and no
   * plugin that stays needs it from another place.
   */
  write: (
    text: string,
    plugin: Plugin,
    about: { oldKey: string | undefined; hasAdded: boolean; isOurs: boolean }
  ) => { text: string; key: string; hasAdded: boolean }
  remove: (text: string, key: string, isOurs: boolean) => string
}

const settingsIn = (text: string): JsonObject => {
  const settings = parseJson(text)
  if (!isObject(settings)) throw new Refused("is not valid JSON")
  return settings
}

/** Where an agent's settings are. `path` is the file of an earlier run. */
export function pluginListOf(
  home: Home,
  agent: Agent,
  path?: string
): PluginList | null {
  if (!isPluginAgent(agent)) return null
  const root = home.agents[agent]
  if (agent !== "opencode")
    return marketplaceList(agent, path ?? join(root, "settings.json"))
  const files = ["opencode.json", "opencode.jsonc"].map((name) =>
    join(root, name)
  )
  const [first = ""] = files
  return packageList(path ?? files.find((each) => existsSync(each)) ?? first)
}

// Claude Code, Copilot CLI and Factory Droid

const ENABLED = "enabledPlugins"
const MARKETPLACES = "extraKnownMarketplaces"

type MarketplaceAgent = Exclude<PluginAgent, "opencode">

/**
 * Marketplaces that an agent knows without being told. A file that names a
 * plugin of one need not say where it is.
 */
const BUILT_IN: Record<MarketplaceAgent, Record<string, PluginSource>> = {
  claude: {
    "claude-plugins-official": {
      type: "github",
      repo: "anthropics/claude-plugins-official",
    },
  },
  copilot: {
    "awesome-copilot": { type: "github", repo: "github/awesome-copilot" },
  },
  droid: {},
}

/** What the agents call a git address. In Claude Code `url` is one file. */
const GIT: Record<MarketplaceAgent, "git" | "url"> = {
  claude: "git",
  copilot: "git",
  droid: "url",
}

const LOCAL: Problem = {
  kind: "held",
  why: "comes from a folder or file on this machine, so it stays here",
}
const PRIVATE: Problem = {
  kind: "held",
  why: "comes from an address with a login, or one that is not public, so it stays here",
}

function readSource(
  agent: MarketplaceAgent,
  declared: unknown
): PluginSource | Problem {
  const source = isObject(declared) ? declared.source : undefined
  if (!isObject(source)) return unknownForm("its marketplace")
  const { source: type, ref, ...rest } = source
  if (type === "directory" || type === "file" || type === "settings")
    return LOCAL
  if ("headers" in rest || "headersHelper" in rest || "authToken" in rest)
    return PRIVATE
  const isGit = type === "git" || type === GIT[agent]
  const { repo, url, ...others } = rest
  const [extra] = Object.keys(others)
  if (extra !== undefined)
    return {
      kind: "skipped",
      why: `its marketplace uses "${extra}", which cannot be synced`,
    }
  if (type !== "github" && !isGit)
    return {
      kind: "skipped",
      why: "its marketplace is of a kind that cannot be synced",
    }
  const { data } = PluginSource.safeParse({
    ...(isGit ? { type: "git", url } : { type: "github", repo }),
    ...(ref === undefined ? {} : { ref }),
  })
  // The address itself is not shown: it may hold a login.
  return data ? plainSource(data) : PRIVATE
}

const unknownForm = (what: string): Problem => ({
  kind: "skipped",
  why: `${what} has a form this version does not know`,
})

function nativeSource(agent: MarketplaceAgent, source: PluginSource) {
  if (source.type === "npm") throw new Refused("has no marketplace")
  const ref = source.ref === undefined ? {} : { ref: source.ref }
  return source.type === "github"
    ? { source: "github", repo: source.repo, ...ref }
    : { source: GIT[agent], url: source.url, ...ref }
}

function marketplaceList(agent: MarketplaceAgent, path: string): PluginList {
  /** Claude Code has a second name for the list, which it reads last. */
  const declaredIn = (settings: JsonObject, name: string) =>
    valueAt(settings, [MARKETPLACES, name]) ??
    (agent === "claude"
      ? valueAt(settings, ["additionalMarketplaces", name])
      : undefined)
  const builtIn = (name: string) =>
    Object.hasOwn(BUILT_IN[agent], name) ? BUILT_IN[agent][name] : undefined

  return {
    file: { agent, path },
    hasOff: true,

    read(settings) {
      const enabled = settings[ENABLED]
      if (!isObject(enabled)) return null
      return Object.entries(enabled).flatMap(([key, value]) => {
        const at = key.lastIndexOf("@")
        const [name, marketplace] = [key.slice(0, at), key.slice(at + 1)]
        if (at < 1 || isReservedMarketplace(marketplace)) return []
        const declared = declaredIn(settings, marketplace)
        const source =
          declared === undefined
            ? builtIn(marketplace)
            : readSource(agent, declared)
        const isOn = typeof value === "boolean" ? value : undefined
        const known = source && "type" in source ? source : undefined
        const problem = source && "why" in source ? source : undefined
        const path = pluginPath({ name, marketplace, source: ANY_SOURCE })
        return [{ key, path, name, marketplace, isOn, source: known, problem }]
      })
    },

    write(original, plugin, about) {
      let text = original
      const { marketplace = "", source, enabled } = plugin
      const settings = settingsIn(text)
      const declared = declaredIn(settings, marketplace)
      const there =
        declared === undefined
          ? builtIn(marketplace)
          : readSource(agent, declared)
      const isSame =
        there && "type" in there && isSameSource(there, plainSource(source))
      let { hasAdded } = about
      if (there && !isSame && !(about.isOurs && declared !== undefined))
        throw new Refused(
          `another marketplace is called ${marketplace} here, so nothing was switched on`
        )
      if (!isSame) {
        const native = nativeSource(agent, source)
        const at = [MARKETPLACES, marketplace]
        text = editJson(
          text,
          declared === undefined ? at : [...at, "source"],
          declared === undefined ? { source: native } : native
        )
        hasAdded = true
      }
      const key = pluginId(plugin)
      if (valueAt(settings, [ENABLED, key]) !== enabled)
        text = editJson(text, [ENABLED, key], enabled)
      return { text, key, hasAdded }
    },

    remove(original, key, isOurs) {
      const text = editJson(original, [ENABLED, key], undefined)
      if (!isOurs) return text
      const settings = settingsIn(text)
      const marketplace = key.slice(key.lastIndexOf("@") + 1)
      const plugins = settings[ENABLED]
      const isUsed =
        isObject(plugins) &&
        Object.keys(plugins).some((each) => each.endsWith(`@${marketplace}`))
      const declared = valueAt(settings, [MARKETPLACES, marketplace])
      // With another key in it the user has made it theirs.
      const isAsWritten =
        isObject(declared) && Object.keys(declared).join() === "source"
      return isUsed || !isAsWritten
        ? text
        : editJson(text, [MARKETPLACES, marketplace], undefined)
    },
  }
}

/** A plugin of a marketplace has the same file wherever that is. */
const ANY_SOURCE: PluginSource = { type: "github", repo: "any/any" }

// OpenCode

/**
 * OpenCode 2 calls the list `plugins` and still reads `plugin`, the only name
 * that every OpenCode 1 takes.
 */
const LIST_NAMES = ["plugins", "plugin"] as const

/** `package@version`. The package may begin with an @ too. */
const PACKAGE = /^((?:@[^@/]+\/)?[^@/]+)(?:@(.+))?$/

function packageList(path: string): PluginList {
  const listsIn = (settings: JsonObject) =>
    LIST_NAMES.flatMap((name) => {
      const list = settings[name]
      return Array.isArray(list) ? [{ name, list: list as unknown[] }] : []
    })
  const removeFrom = (original: string, key: string) => {
    let text = original
    for (const { name, list } of listsIn(settingsIn(original)))
      for (let i = list.length - 1; i >= 0; i--)
        if (list[i] === key) text = editJson(text, [name, i], undefined)
    return text
  }
  return {
    file: { agent: "opencode", path },
    hasOff: false,

    read(settings) {
      const lists = listsIn(settings)
      if (lists.length === 0) return null
      return lists.flatMap(({ list }) => list.flatMap(readPackage))
    },

    write(text, plugin, { oldKey }) {
      const { source } = plugin
      if (source.type !== "npm") throw new Refused("is not an npm package")
      const key =
        source.version === undefined
          ? source.package
          : `${source.package}@${source.version}`
      const settings = settingsIn(text)
      const lists = listsIn(settings)
      const isIt = (each: unknown) =>
        each === oldKey ||
        (typeof each === "string" && PACKAGE.exec(each)?.[1] === source.package)
      for (const { name, list } of lists) {
        const index = list.findIndex(isIt)
        if (index >= 0)
          return {
            text:
              list[index] === key ? text : editJson(text, [name, index], key),
            key,
            hasAdded: false,
          }
      }
      const [first] = lists
      const at = [first?.name ?? "plugin", first?.list.length ?? 0]
      return { text: editJson(text, at, key), key, hasAdded: false }
    },

    remove: (text, key) => removeFrom(text, key),
  }
}

function readPackage(entry: unknown): Listed[] {
  const [spec, options] = Array.isArray(entry)
    ? entry
    : isObject(entry)
      ? [entry.package, entry.options]
      : [entry]
  if (typeof spec !== "string") return []
  // These switch plugins off that OpenCode has or finds itself.
  if (/^-|^\*$|\.\*$/.test(spec)) return []
  const [, name = spec, version] = PACKAGE.exec(spec) ?? []
  // A package may be named with the place that it is taken from.
  const isLocal = [spec, version ?? ""].some((each) =>
    /^(?:[.~/\\]|file:|[A-Za-z]:[\\/])/.test(each)
  )
  const isAddress =
    /[:]/.test(spec) ||
    /[/\\]/.test(version ?? "") ||
    (!name.startsWith("@") && /\//.test(name))
  const { data: source } = PluginSource.safeParse({
    type: "npm",
    package: name,
    ...(version === undefined ? {} : { version }),
  })
  const problem = ((): Problem | undefined => {
    if (isLocal) return LOCAL
    if (isAddress) return PRIVATE
    if (options !== undefined)
      return { kind: "skipped", why: "has options, which cannot be synced" }
    if (!source)
      return {
        kind: "skipped",
        why: "is not on one version, so it would change by itself",
      }
  })()
  return [
    {
      key: spec,
      path: pluginPath({ name, source: { type: "npm", package: name } }),
      name,
      isOn: true,
      source: problem ? undefined : source,
      problem,
    },
  ]
}
