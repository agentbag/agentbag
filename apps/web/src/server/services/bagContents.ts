import {
  AGENT_NAMES,
  AGENTS,
  type Agent,
  HookDef,
  type Manifest,
  McpServer,
  type Plugin,
  parseBagPath,
  pluginId,
  readPlugin,
  sourceAddress,
  stripMcpSecrets,
} from "@agentbag/contract"
import { HOOK_MOMENTS, HOOK_SCRIPTS } from "@/lib/bag-items"
import { skillDescription } from "@/lib/front-matter"
import { layer, type Release } from "./packs"

export type ItemFile = {
  path: string
  /** Inside its item, for example `references/api.md`. */
  name: string
  sha256: string
  size: number
  /** `changed` and `removed` say what the bag did to a pack's file. */
  state: "own" | "pack" | "changed" | "removed"
  /** The pack that supplies this path, also under an own file. */
  pack: string | null
}

export type Item = {
  id: string
  title: string
  description: string | null
  /** The command or address of a server or a hook. */
  code: string | null
  /** Short facts, such as when a hook runs. */
  facts: string[]
  /** Variables that the user sets on each machine. */
  needs: string[]
  /** What a plugin's file says. */
  plugin?: Pick<
    Plugin,
    "name" | "marketplace" | "source" | "agents" | "enabled"
  >
  /** The pack it comes from. */
  pack: string | null
  /** What the bag did to the pack's item. */
  change: "changed" | "removed" | null
  /** May leave some out: `fileCount` counts all of them. */
  files: ItemFile[]
  fileCount: number
}

export const GROUPS = [
  "skills",
  "instructions",
  "mcp",
  "hooks",
  "memory",
  "plugins",
  "other",
] as const
/** `items` may leave some out: `total` counts all of them. */
export type Group = {
  kind: (typeof GROUPS)[number]
  items: Item[]
  total: number
}

const LONGEST_TEXT = 500
/**
 * Cursor keeps personal rules in its app, where no file reaches them. It is not
 * named: the public pack pages show this too, and they name proven agents only.
 */
const RULES_READERS = "Read by every agent that keeps its rules in a file."
const MOST_FILES = 100
/** Every open page reads all groups again after each change. */
const MOST_BYTES = 800 * 1024

/** An agent that this server does not know keeps its id. */
export const agentName = (agent: string) =>
  AGENTS.includes(agent as Agent) ? AGENT_NAMES[agent as Agent] : agent

const momentOf = (event: string) =>
  (HOOK_MOMENTS as Record<string, string>)[event] ?? event

/**
 * The files of a bag, each with what the bag did to the pack's file at its path.
 * `names` are the packs' in the order of the releases.
 */
export function filesOf(
  releases: Release[],
  names: string[],
  own: Manifest
): Omit<ItemFile, "name">[] {
  const packed = layer(releases, {}).files
  const received = layer(releases, own).files
  const paths = new Set([...Object.keys(packed), ...Object.keys(received)])
  return [...paths].sort().flatMap((path): Omit<ItemFile, "name">[] => {
    const under = at(packed, path)
    const file = at(received, path)
    const pack =
      typeof under?.source === "number" ? (names[under.source] ?? null) : null
    if (file) {
      const { sha256, size, source } = file
      const state = source !== "own" ? "pack" : under ? "changed" : "own"
      return [{ path, sha256, size, state, pack }]
    }
    // Without a marker it is left out because it collides with an own file.
    if (!under || !at(own, path)) return []
    const { sha256, size } = under
    return [{ path, sha256, size, state: "removed", pack }]
  })
}

function at<T>(files: Record<string, T>, path: string) {
  return Object.hasOwn(files, path) ? files[path] : undefined
}

/** The files whose text says what an item is. */
export function describesItem(path: string) {
  const parsed = parseBagPath(path)
  if (parsed?.kind === "skill") return parsed.rest === "SKILL.md"
  return ["mcp", "hook", "plugin"].includes(parsed?.kind ?? "")
}

/** `texts` holds the start of the files that `describesItem` names, by hash. */
export function groupItems(
  files: Omit<ItemFile, "name">[],
  texts: ReadonlyMap<string, string>
): Group[] {
  const groups = new Map<Group["kind"], Map<string, Item>>()
  for (const file of files) {
    const { kind, id, name, blank } = placeOf(file)
    const items = groups.get(kind) ?? new Map<string, Item>()
    groups.set(kind, items)
    const item = items.get(id) ?? {
      id,
      description: null,
      code: null,
      facts: [],
      needs: [],
      pack: null,
      change: null,
      files: [],
      fileCount: 0,
      ...blank,
    }
    items.set(id, item)
    item.files.push({ ...file, name })
    const text = texts.get(file.sha256)
    if (text !== undefined && describesItem(file.path)) {
      Object.assign(item, aboutItem(kind, text))
    }
  }
  return GROUPS.flatMap((kind) => {
    const items = groups.get(kind)
    if (!items) return []
    return [{ kind, items: [...items.values()].map(whole), total: items.size }]
  })
}

/** An item with what follows from all of its files. */
function whole(item: Item): Item {
  const { files } = item
  const pack = files.find((file) => file.pack !== null)?.pack ?? null
  const change = !pack
    ? null
    : files.every(({ state }) => state === "removed")
      ? "removed"
      : files.some(({ state }) => state !== "pack")
        ? "changed"
        : null
  return { ...item, pack, change, fileCount: files.length }
}

/**
 * Cuts long texts and long lists, so that all groups together stay under
 * `MOST_BYTES`. A small group is whole, however big the others are.
 */
export function fitGroups(groups: Group[]): Group[] {
  const sized = groups.map((group) => {
    const items = group.items.map(shortItem)
    const sizes = items.map((item) => Buffer.byteLength(JSON.stringify(item)))
    return { group, items, sizes, size: sizes.reduce((a, b) => a + b, 0) }
  })
  let left = MOST_BYTES
  const fitted = new Map<Group["kind"], Group>()
  const smallestFirst = [...sized].sort((a, b) => a.size - b.size)
  for (const [index, { group, items, sizes }] of smallestFirst.entries()) {
    const share = left / (smallestFirst.length - index)
    let used = 0
    let count = 0
    for (const size of sizes) {
      if (used + size > share) break
      used += size
      count += 1
    }
    left -= used
    fitted.set(group.kind, { ...group, items: items.slice(0, count) })
  }
  return groups.map((group) => fitted.get(group.kind) ?? group)
}

function shortItem(item: Item): Item {
  return {
    ...item,
    title: shortText(item.title),
    description: item.description && shortText(item.description),
    code: item.code && shortText(item.code),
    facts: item.facts.map(shortText),
    files: shortFiles(item.files),
  }
}

export function shortText(text: string) {
  if (text.length <= LONGEST_TEXT) return text
  // Not half of a character that takes two places.
  return `${text.slice(0, LONGEST_TEXT - 1).replace(/[\ud800-\udbff]$/, "")}…`
}

/** The file that says what an item is and the bag's own ones come first. */
function shortFiles(files: ItemFile[]) {
  if (files.length <= MOST_FILES) return files
  const matters = ({ name, pack, state }: ItemFile) =>
    name === "SKILL.md" || (pack !== null && state !== "pack")
  const kept = new Set(
    [...files.filter(matters), ...files.filter((file) => !matters(file))].slice(
      0,
      MOST_FILES
    )
  )
  return files.filter((file) => kept.has(file))
}

type Place = {
  kind: Group["kind"]
  id: string
  name: string
  blank: Partial<Item> & { title: string }
}

function placeOf({ path, pack }: Omit<ItemFile, "name">): Place {
  const parsed = parseBagPath(path)
  const file = path.slice(path.lastIndexOf("/") + 1)
  if (!parsed) {
    return { kind: "other", id: path, name: file, blank: { title: path } }
  }
  const { name, rest } = parsed
  const title = name
  switch (parsed.kind) {
    case "skill":
      return {
        kind: "skills",
        id: `skills/${name}`,
        name: rest,
        blank: { title },
      }
    case "memory":
      return {
        kind: "memory",
        id: `memory/${name}`,
        name: rest,
        blank: { title },
      }
    case "plugin":
      return { kind: "plugins", id: path, name: file, blank: { title } }
    case "mcp":
      return { kind: "mcp", id: path, name: file, blank: { title } }
    case "hook":
      return { kind: "hooks", id: path, name: file, blank: { title } }
    case "hook-script":
      // The scripts of all hooks are one item, which is not a hook itself.
      return {
        kind: "hooks",
        id: HOOK_SCRIPTS,
        name: rest,
        blank: { title: "Scripts", description: "Files that the hooks run." },
      }
    case "pack-instructions":
      return {
        kind: "instructions",
        id: path,
        name: file,
        blank: { title: pack ?? name, description: RULES_READERS },
      }
    case "instructions":
      return {
        kind: "instructions",
        id: path,
        name: file,
        blank:
          name === "shared"
            ? { title: "Shared", description: RULES_READERS }
            : {
                title: agentName(name),
                description: `Read by ${agentName(name)} only.`,
              },
      }
  }
}

function aboutItem(kind: Group["kind"], text: string): Partial<Item> {
  if (kind === "skills") return { description: skillDescription(text) }
  if (kind === "plugins") return aboutPlugin(text)
  const json = parseJson(text)
  if (kind === "mcp") {
    const parsed = McpServer.safeParse(json)
    if (!parsed.success) return { description: "This file cannot be read." }
    // The tool took the secrets out already. This is for a file it did not make.
    const { server, variables } = stripMcpSecrets(parsed.data)
    return {
      title: server.name,
      facts: [server.transport],
      code: server.url ?? [server.command, ...(server.args ?? [])].join(" "),
      needs: variables,
    }
  }
  const parsed = HookDef.safeParse(json)
  if (!parsed.success) return { description: "This file cannot be read." }
  const { event, matcher, command, agents } = parsed.data
  return {
    facts: [
      momentOf(event) + (matcher ? ` (${matcher})` : ""),
      agents ? agents.map(agentName).join(", ") : "Every agent",
    ],
    code: command,
  }
}

function aboutPlugin(text: string): Partial<Item> {
  const plugin = readPlugin(text)
  if (!plugin) return { description: "This file cannot be read." }
  const { name, marketplace, source, agents, enabled } = plugin
  return {
    title: pluginId(plugin),
    code: sourceAddress(source),
    facts: [enabled ? "On" : "Off", agents.map(agentName).join(", ")],
    plugin: {
      name,
      ...(marketplace === undefined ? {} : { marketplace }),
      source,
      agents,
      enabled,
    },
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
