import { createHash } from "node:crypto"
import {
  AGENTS,
  type Change,
  canonicalJson,
  DEFAULT_LIMITS,
  type FileEntry,
  HookDefInput,
  isIgnoredPath,
  McpServerInput,
  PluginInput,
  PluginSource,
  parseBagPath,
  pluginId,
  pluginPath,
  readPlugin,
} from "@agentbag/contract"
import { SHARED_INSTRUCTIONS } from "@/lib/bag-items"
import { serverFrom, withVersion } from "@/lib/mcp-catalog"
import { withoutCredentials } from "@/lib/server-form"
import { skillProblem } from "@/lib/skill-text"
import type { Item } from "./bagContents"
import * as bags from "./bags"
import * as bagView from "./bagView"
import * as blobs from "./blobs"
import { ServiceError } from "./errors"
import * as mcpCatalog from "./mcpCatalog"
import * as versions from "./versions"

/*
 * What a person writes into a bag on the website. Each edit is one version of
 * kind `web`, made by the same `push` as a machine's sync.
 */

/** A change that is not made, with the words for the person who asked for it. */
export class EditRefused extends Error {}

type Edit = {
  accountId: string
  bagId: string
  changeId: string
  /** The head that the person looks at. */
  seenSeq: number
}

/** The bag's items, and its files with those that its packs bring. */
async function bagOf({ accountId, bagId }: Edit) {
  const { files } = await bags.resolve(accountId, bagId)
  const state = await bags.headOf(accountId, bagId)
  const { groups } = await bagView.contentsNow(accountId, state)
  const items = groups.flatMap(({ kind, items }) =>
    items.map((item) => ({ ...item, kind }))
  )
  return { files: files as Record<string, FileEntry>, items }
}

type Bag = Awaited<ReturnType<typeof bagOf>>

const fileAt = ({ files }: Bag, path: string) =>
  Object.hasOwn(files, path) ? files[path] : undefined

function push(edit: Edit, changes: Change[], message: string) {
  const { accountId, bagId, changeId, seenSeq } = edit
  const request = { changeId, baseSeq: seenSeq, changes, message }
  const author = { accountId, machineId: null }
  // A skill of somebody else that is edited here keeps its origin.
  return versions.push(author, bagId, request, seenSeq, {})
}

/**
 * Writes one file. `base` is the hash of the content that the person started
 * from, and `null` for a new file: nobody writes over what they have not seen.
 */
export async function write(
  edit: Edit,
  { path, text, base }: { path: string; text: string; base: string | null },
  /** What the history says instead of "Edited …". */
  about?: string
) {
  const bag = await bagOf(edit)
  const current = fileAt(bag, path)
  if (base === null && current) {
    throw new EditRefused("There is one with this name in the bag already.")
  }
  if (base !== null && current?.sha256 !== base) {
    throw new EditRefused(
      "This file changed since you opened it. Copy your text, open the file again and put it in there."
    )
  }
  const content = checkedText(bag, path, text, base === null)
  const bytes = Buffer.from(content)
  // Before the scan for secrets, which takes long on a large text.
  if (bytes.length > DEFAULT_LIMITS.maxFileBytes) throw versions.tooLarge()

  const sha256 = createHash("sha256").update(bytes).digest("hex")
  const { accountId, bagId } = edit
  await blobs.store({ accountId, machineId: null }, bagId, sha256, bytes)
  // A script runs only with this, and nobody can set it on a website.
  const isScript = current ? current.exec === true : content.startsWith("#!")
  const file = {
    ...{ path, sha256, size: bytes.length },
    ...(isScript && { exec: true as const }),
  }
  const message =
    about ?? `${base === null ? "Added" : "Edited"} ${nameOf(path, content)}`
  return push(edit, [{ op: "put", ...file }], message)
}

/** What the history calls the thing at a path. */
function nameOf(path: string, content: string) {
  const parsed = parseBagPath(path)
  if (parsed?.kind === "skill" && parsed.rest === "SKILL.md") {
    return `the skill ${parsed.name}`
  }
  if (parsed?.kind === "mcp") return `the MCP server ${parsed.name}`
  if (parsed?.kind === "hook") return `the hook ${parsed.name}`
  if (parsed?.kind === "plugin") {
    const plugin = readPlugin(content)
    if (plugin) return `the plugin ${pluginId(plugin)}`
  }
  return path
}

/** The text as it is stored, once it passed the checks for its kind. */
function checkedText(bag: Bag, path: string, text: string, isNew: boolean) {
  const parsed = parseBagPath(path)
  if (!parsed || isIgnoredPath(path)) {
    throw new EditRefused(
      "Use a name of letters, digits, dots and hyphens. Some names, such as .env, never go into a bag."
    )
  }
  const { kind, name, rest } = parsed
  switch (kind) {
    case "skill": {
      const id = `skills/${name}`
      const skill = bag.items.find((item) => item.id === id)
      const isThere = skill && skill.change !== "removed"
      if (rest !== "SKILL.md") {
        if (!isThere) throw new EditRefused("This skill is not in the bag.")
        return text
      }
      if (isNew && isThere) {
        throw new EditRefused("There is a skill with this name in the bag.")
      }
      const problem = skillProblem(text, isNew ? name : null)
      if (problem) throw new EditRefused(problem)
      return text
    }
    case "mcp":
      return checkedServer(bag, path, text, isNew ? name : null)
    case "hook":
      return checkedHook(text, name)
    case "plugin":
      return checkedPlugin(text, path)
    case "instructions":
      if (name !== SHARED_INSTRUCTIONS && !AGENTS.some((id) => id === name)) {
        throw new EditRefused("No agent that we know reads this file.")
      }
      return text
    case "memory":
    case "pack-instructions":
      if (isNew) throw new EditRefused("These files come from elsewhere.")
      return text
    case "hook-script":
      return text
  }
}

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new EditRefused("This is not valid JSON.")
  }
}

/** `newName` is the name that a new server must have, which is its file's. */
function checkedServer(
  bag: Bag,
  path: string,
  text: string,
  newName: string | null
) {
  const { success, data } = McpServerInput.safeParse(jsonOf(text))
  if (!success) {
    throw new EditRefused(
      "An MCP server needs a name, a transport, and a command or an address."
    )
  }
  // `push` looks for this as well, but by then the text is stored.
  if (withoutCredentials(data)) {
    const message = "An MCP server holds a credential, not a placeholder"
    throw new ServiceError("secret_detected", message, { paths: [path] })
  }
  if (newName !== null && data.name !== newName) {
    throw new EditRefused("The server and its file must have the same name.")
  }
  const { url } = data
  if (url !== undefined && !/^(?:https?:\/\/|\$\{)/i.test(url)) {
    throw new EditRefused("The address must start with https:// or http://.")
  }
  // An agent holds one server of a name: the second would replace the first.
  const isTaken = bag.items.some(
    ({ kind, id, title, change }) =>
      kind === "mcp" &&
      id !== path &&
      change !== "removed" &&
      title === data.name
  )
  if (isTaken) {
    throw new EditRefused(`Another server in the bag is called ${data.name}.`)
  }
  return canonicalJson(data)
}

function checkedHook(text: string, name: string) {
  const { success, data } = HookDefInput.safeParse(jsonOf(text))
  if (!success) throw new EditRefused("A hook needs an event and a command.")
  if (data.name !== name) {
    throw new EditRefused("The hook and its file must have the same name.")
  }
  return canonicalJson(data)
}

function checkedPlugin(text: string, path: string) {
  const json = jsonOf(text)
  const { success, data } = PluginInput.safeParse(json)
  if (!success) {
    const { source } = Object(json) as { source?: unknown }
    throw new EditRefused(
      PluginSource.safeParse(source).success
        ? "A plugin needs a name, on or off, and agents that take its kind."
        : "A plugin has to come from a public address: a GitHub repository, a git address with https and no login in it, or an npm package on one version."
    )
  }
  if (pluginPath(data) !== path) {
    throw new EditRefused(
      "The name of a plugin cannot be changed. Remove it and add the other one."
    )
  }
  return canonicalJson(data)
}

/** Switches a plugin on or off for all agents that it is for. */
export async function switchPlugin(
  edit: Edit,
  { path, on }: { path: string; on: boolean }
) {
  const { accountId, bagId } = edit
  const file = await bagView.file(accountId, bagId, path, { whole: true })
  const plugin = file.status === "text" ? readPlugin(file.text) : undefined
  if (!plugin || file.status !== "text") throw notThere()
  const text = canonicalJson({ ...plugin, enabled: on })
  return write(
    edit,
    { path, text, base: file.sha256 },
    `Switched ${on ? "on" : "off"} the plugin ${pluginId(plugin)}`
  )
}

/** Takes one file out of an item that has more of them. */
export async function removeFile(edit: Edit, path: string) {
  const bag = await bagOf(edit)
  const parsed = parseBagPath(path)
  if (!fileAt(bag, path)) throw notThere()
  if (parsed?.kind === "skill" && parsed.rest === "SKILL.md") {
    throw new EditRefused("A skill needs this file. Remove the whole skill.")
  }
  return push(edit, [{ path, op: "delete" }], `Removed ${path}`)
}

const notThere = () => new EditRefused("It is no longer in the bag.")

/** Takes an item out with all of its files. */
export async function removeItem(edit: Edit, id: string) {
  const { items } = await bagOf(edit)
  const item = items.find((each) => each.id === id)
  const paths = item ? filesIn(item) : []
  if (!item || paths.length === 0) throw notThere()
  const what =
    item.kind === "skills"
      ? `the skill ${item.title}`
      : item.kind === "mcp"
        ? `the MCP server ${item.title}`
        : item.kind === "plugins"
          ? `the plugin ${item.title}`
          : item.kind === "hooks" && paths.length === 1
            ? `the hook ${item.title}`
            : id
  const changes = paths.map((path) => ({ path, op: "delete" as const }))
  return push(edit, changes, `Removed ${what}`)
}

/** The paths of an item that the machines receive. */
const filesIn = ({ files }: Item) =>
  files.filter(({ state }) => state !== "removed").map(({ path }) => path)

// The MCP catalogue

const catalogMoved = () =>
  new EditRefused("The catalogue changed just now. Look at the server again.")

/** The entry that the person looked at, or a refusal when it changed since. */
async function shownEntry(name: string, version: string) {
  const found = await mcpCatalog.find(name)
  if (found?.version !== version) throw catalogMoved()
  return found.entry
}

/** Adds a server of the catalogue, made from our copy and never from a request. */
export async function addServer(
  edit: Edit,
  request: {
    entry: string
    version: string
    option: number
    include: string[]
    name: string
  }
) {
  const { option, include, name } = request
  const entry = await shownEntry(request.entry, request.version)
  const made = serverFrom(entry, option, { name, include: new Set(include) })
  if (!made) throw new EditRefused("This server cannot be added from here.")
  const text = canonicalJson(made.server)
  return write(edit, { path: `mcp/${name}.json`, text, base: null })
}

/** Moves a server of the bag to the version that the catalogue has now. */
export async function updateServer(
  edit: Edit,
  {
    entry: name,
    version,
    path,
  }: { entry: string; version: string; path: string }
) {
  const entry = await shownEntry(name, version)
  const { accountId, bagId } = edit
  const current = fileAt(await bagOf(edit), path)
  const file = await bagView.file(accountId, bagId, path, { whole: true })
  if (!current || file.status !== "text") throw notThere()
  const { success, data } = McpServerInput.safeParse(jsonOf(file.text))
  const newer = success ? withVersion(data, entry) : null
  if (!newer) throw catalogMoved()
  const text = canonicalJson(newer)
  return write(edit, { path, text, base: current.sha256 })
}
