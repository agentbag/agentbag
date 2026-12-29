import { stat } from "node:fs/promises"
import { dirname } from "node:path"
import { isDeepStrictEqual } from "node:util"
import {
  AGENT_NAMES,
  AGENTS,
  type Agent,
  agentsForPlugin,
  canonicalJson,
  isSameSource,
  type Plugin,
  PluginInput,
  type PluginSource,
  parseBagPath,
  readPlugin,
  sourceKey,
} from "@agentbag/contract"
import { identityOf, Refused, sha256 } from "../disk.ts"
import { messageOf } from "../io.ts"
import { isObject, type JsonObject, parseJson } from "../json-edit.ts"
import type { Item } from "../state.ts"
import {
  type Listed,
  type PluginList,
  type Problem,
  pluginListOf,
} from "./plugin-lists.ts"
import {
  decode,
  editText,
  hashOf,
  keepCopy,
  nothingFound,
  readText,
} from "./settings.ts"
import type { Found, Operation, Outcome, Place, Scan, Source } from "./types.ts"

/** An agent's own list of plugins, for an agent whose settings hold one. */
export function pluginSources(place: Place, agent: Agent): Source[] {
  const list = pluginListOf(place.home, agent)
  return list ? [plugins(place, list)] : []
}

/** The same place in the file of an earlier run, whose folder may be another. */
export function pluginsAt(
  place: Place,
  agent: Agent,
  path: string
): Source | null {
  const list = pluginListOf(place.home, agent, path)
  return list && plugins(place, list)
}

/** What `read` of an item says: we have added the plugin's marketplace. */
const HAS_ADDED = "marketplace"

const hashOfPlugin = (isOn: boolean, source: PluginSource) =>
  hashOf({ isOn, source: sourceKey(source) })

/**
 * One agent's list of plugins, one bag file for each. Only the list is read and
 * written: which plugins, from where, on or off. The agent downloads them by
 * itself, and nothing of a plugin is ever read here.
 */
export function plugins(place: Place, list: PluginList): Source {
  const { agent, path: file } = list.file
  const id = `plugins:${agent}:${file}`
  const items = () => place.ledger.sources[id]?.items ?? {}

  /** Whether the agent should have an entry for the bag's plugin. */
  const isFor = (plugin: Plugin) =>
    plugin.agents.includes(agent) &&
    agentsForPlugin(plugin).includes(agent) &&
    (plugin.enabled || list.hasOff)

  const textOf = (path: string) =>
    place.ledger.files[path]?.text ?? items()[path]?.text

  const fileOf = (path: string, listed: Listed, plugin: Plugin) => {
    const known = textOf(path)
    const isSame =
      known !== undefined && isDeepStrictEqual(readPlugin(known), plugin)
    const bytes = Buffer.from(isSame ? known : canonicalJson(plugin))
    const entry = { sha256: sha256(bytes), size: bytes.length }
    return { path, key: listed.key, bytes, entry }
  }

  /**
   * The places that the plugins of each marketplace come from, once the
   * operations are done. The settings have room for one.
   */
  const wantedFrom = (operations: Operation[]) => {
    const texts = new Map(
      Object.keys(items()).map((path) => [path, textOf(path)])
    )
    for (const { path, next } of operations)
      texts.set(path, next ? decode(next.bytes) : undefined)
    const wanted = new Map<string, Set<string>>()
    for (const text of texts.values()) {
      const { marketplace, source } = readPlugin(text) ?? {}
      if (!marketplace || !source) continue
      const places = wanted.get(marketplace) ?? new Set()
      wanted.set(marketplace, places.add(sourceKey(source)))
    }
    return wanted
  }

  /** `null` for one that has nothing to do with the bag's plugin. */
  const foundAt = (
    listed: Listed,
    others: Map<Agent, Listed[]>
  ): Omit<Found, "mtimeMs"> | { why: Problem; isApart?: true } => {
    const { path, isOn, problem } = listed
    const item = items()[path]
    const text = textOf(path)
    const bag = readPlugin(text)
    if (problem) return { why: problem }
    if (isOn === undefined)
      return { why: skipped("has a form this version does not know") }
    const source = listed.source ?? bag?.source
    if (!source)
      return { why: skipped("these settings do not say where it comes from") }
    const hash = hashOfPlugin(isOn, source)
    const read = item?.read
    if (item?.hash === hash)
      return {
        path,
        key: listed.key,
        entry: item.entry,
        bytes: Buffer.from(text ?? ""),
        hash,
        read,
      }
    if (bag && (item || isFor(bag))) {
      if (!item && !isOn && bag.enabled) return { why: OFF_HERE }
      if (!item && listed.marketplace && !isSameSource(source, bag.source))
        return {
          why: skipped("your bag has it from another marketplace of that name"),
        }
      const plugin = {
        ...bag,
        enabled: isOn,
        source: isSameSource(source, bag.source) ? bag.source : source,
      }
      return { ...fileOf(path, listed, plugin), hash, read }
    }
    if (bag)
      return {
        isApart: true,
        why: skipped(
          `your bag does not have it on for ${AGENT_NAMES[agent]}, so this one is only here`
        ),
      }
    // One that is recorded was in a bag, on or off, before the server went back.
    if (!isOn && !item) return { why: OFF_HERE }

    // New to the bag. Every agent that has it too makes the same file of it.
    const having = AGENTS.flatMap((each) => {
      const same = others.get(each)?.find((other) => other.path === path)
      return same?.isOn === isOn && same.source
        ? [{ each, source: same.source }]
        : []
    })
    const first = having[0]?.source ?? source
    if (!isSameSource(first, source))
      return {
        why: skipped("another agent here has it from another marketplace"),
      }
    const { data } = PluginInput.safeParse({
      name: listed.name,
      ...(listed.marketplace ? { marketplace: listed.marketplace } : {}),
      source: first,
      agents: having
        .filter((each) => isSameSource(each.source, first))
        .map(({ each }) => each),
      enabled: isOn,
    })
    return data
      ? { ...fileOf(path, listed, data), hash, read }
      : { why: skipped("has a name this version does not know") }
  }

  return {
    id,
    agent,
    label: `plugins in ${file}`,
    belongs: (path) => parseBagPath(path)?.kind === "plugin",
    takes(_, bytes) {
      const plugin = readPlugin(Buffer.from(bytes).toString("utf8"))
      return !plugin || isFor(plugin)
    },

    async scan(): Promise<Scan> {
      let settings: JsonObject | null
      try {
        settings = await readSettings(list)
      } catch (error) {
        return nothingFound(file, messageOf(error))
      }
      const listed = settings && list.read(settings)
      if (!listed) return nothingFound()
      const { mtimeMs } = await stat(file)
      const unclear = new Set<string>()
      const passedOver: string[] = []
      const scan: Scan = {
        identity: await identityOf(dirname(file)),
        isThere: true,
        found: new Map(),
        isUnclear: (path) => unclear.has(path),
        passedOver,
        notes: [],
      }
      const others = await listsOf(place, agent, listed)
      for (const each of listed) {
        const found = foundAt(each, others)
        if (!("why" in found)) {
          if (!scan.found.has(found.path))
            scan.found.set(found.path, { ...found, mtimeMs })
          continue
        }
        passedOver.push(each.path)
        if (!found.isApart) unclear.add(each.path)
        // A local path or an address with a login is not for the screen.
        const isAddress = each.problem?.kind === "held" && !each.marketplace
        const name = isAddress ? "One" : each.key
        scan.notes.push({ what: `Plugin ${name} (${file})`, ...found.why })
      }
      return scan
    },

    async commit(operations) {
      const outcomes = new Map<string, Outcome>()
      const change = (original: string): string => {
        let text = original
        const ours = marketplacesOf(items())
        const wanted = wantedFrom(operations)
        // Another plugin may still need the marketplace of one that goes.
        const inOrder = [
          ...operations.filter(({ next }) => next),
          ...operations.filter(({ next }) => !next),
        ]
        for (const { path, item, next } of inOrder) {
          try {
            if (!next) {
              // Only what stands in the ledger is taken out.
              if (!item) {
                const why =
                  "your bag does not have it on for this agent, so the one that was here stays"
                outcomes.set(path, { kind: "unsupported", why })
                continue
              }
              const { key = "" } = item
              text = list.remove(text, key, ours.has(marketplaceOf(key)))
              outcomes.set(path, { kind: "done", hash: "" })
              continue
            }
            const plugin = readPlugin(decode(next.bytes))
            if (!plugin) {
              const why = "is of a kind this version does not know"
              outcomes.set(path, { kind: "unsupported", why })
              continue
            }
            const { marketplace = "" } = plugin
            const settings = parseJson(text)
            if (!isObject(settings)) throw new Refused("is not valid JSON")
            const wasThere = list
              .read(settings)
              ?.some((each) => each.path === path)
            const written = list.write(text, plugin, {
              oldKey: item?.key,
              hasAdded: ours.has(marketplace),
              isOurs:
                ours.has(marketplace) && wanted.get(marketplace)?.size === 1,
            })
            text = written.text
            if (written.hasAdded) ours.add(marketplace)
            outcomes.set(path, {
              kind: "done",
              hash: hashOfPlugin(plugin.enabled, plugin.source),
              key: written.key,
              ...(written.hasAdded ? { read: HAS_ADDED } : {}),
              ...(wasThere ? { wasThere } : {}),
            })
          } catch (error) {
            outcomes.set(path, { kind: "refused", why: messageOf(error) })
          }
        }
        return text
      }
      try {
        if (operations.some(({ isOwn }) => isOwn))
          await keepCopy(place, list.file)
        await editText(place, list.file, change)
      } catch (error) {
        const why = messageOf(error)
        for (const { path } of operations)
          outcomes.set(path, { kind: "refused", why })
      }
      return outcomes
    },
  }
}

const skipped = (why: string): Problem => ({ kind: "skipped", why })
const OFF_HERE = skipped("is switched off, so it stays only here")

async function readSettings({ file }: PluginList): Promise<JsonObject | null> {
  const text = await readText(file.path)
  if (text === null) return null
  const settings = parseJson(text)
  if (!isObject(settings)) throw new Refused("is not valid JSON")
  return settings
}

/** What each agent that is on here lists, to find the same plugin in them. */
async function listsOf(
  place: Place,
  agent: Agent,
  own: Listed[]
): Promise<Map<Agent, Listed[]>> {
  const lists = new Map([[agent, own]])
  for (const peer of place.peers ?? []) {
    const list = peer === agent ? null : pluginListOf(place.home, peer)
    // One that cannot be read says so itself.
    const settings = list && (await readSettings(list).catch(() => null))
    const listed = settings && list.read(settings)
    if (listed) lists.set(peer, listed)
  }
  return lists
}

const marketplaceOf = (key: string) => key.slice(key.lastIndexOf("@") + 1)

/** The marketplaces that we have added to the settings. */
function marketplacesOf(items: Record<string, Item>): Set<string> {
  return new Set(
    Object.values(items).flatMap(({ key, read }) =>
      key && read === HAS_ADDED ? [marketplaceOf(key)] : []
    )
  )
}
