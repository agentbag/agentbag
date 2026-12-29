import { rm } from "node:fs/promises"
import { basename, dirname } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { AGENTS, type Agent, CLI_NAME } from "@agentbag/contract"
import { claudeHooks, claudeMcp } from "./adapters/claude.ts"
import { codexHooks, codexMcp } from "./adapters/codex.ts"
import { copilotHooks, copilotMcp } from "./adapters/copilot.ts"
import { takeBack } from "./adapters/folders.ts"
import { EVENT_NAMES, type HookFiles, hooks } from "./adapters/hooks.ts"
import { restoreInstructions } from "./adapters/instructions.ts"
import { type McpDialect, mcpServers } from "./adapters/mcp.ts"
import { otherHooks, otherMcp, rootOfHooks } from "./adapters/others.ts"
import { removeOwnHooks } from "./adapters/own-hooks.ts"
import { pluginsAt } from "./adapters/plugins.ts"
import { decode, editText, readBackup, readText } from "./adapters/settings.ts"
import type { Place, Source } from "./adapters/types.ts"
import { Refused, writeInside } from "./disk.ts"
import { messageOf } from "./io.ts"
import { commentsOf, isObject, parseJson } from "./json-edit.ts"
import type { Config, Item, Ledger } from "./state.ts"
import { parseToml, tomlCommentsOf } from "./toml-edit.ts"

/**
 * Makes the machine forget its bag before the first file is removed. If the
 * uninstall is cut off, no later run takes the missing files for deletes. What
 * there is to take back is in the ledger that this gives.
 */
export async function beginUninstall(
  place: Place,
  config: Config
): Promise<Ledger> {
  const { state, ledger } = place
  const sources = { ...ledger.uninstalling }
  for (const [id, record] of Object.entries(ledger.sources))
    sources[id] = {
      ...record,
      items: { ...sources[id]?.items, ...record.items },
    }
  const cleared: Ledger = {
    ...ledger,
    bagId: null,
    seq: 0,
    versionId: null,
    tag: null,
    packs: [],
    files: {},
    sources: {},
    pushed: {},
    pushedSeq: 0,
    pushedId: null,
    claimed: {},
    applying: {},
    seenSeq: 0,
    seenId: null,
    adopt: {},
    behind: [],
    uninstalling: sources,
  }
  await state.saveConfig({ ...config, consent: null })
  await state.saveLedger(cleared)
  await state.removePending()
  return { ...ledger, sources }
}

/**
 * Takes everything back that the ledger lists. What was edited since the last
 * sync stays. `left` has a line for each thing that could not be taken back.
 */
export async function takeAllBack(place: Place) {
  const { sources, replaced, backups } = place.ledger
  return takeBackFrom(place, {
    ids: [...Object.keys(sources), ...Object.keys(replaced)],
    agents: AGENTS,
    backups: Object.keys(backups),
  })
}

/**
 * Takes back what the ledger lists of these places, of these agents' session
 * hooks and of these settings files. `isDone` is false when something failed
 * that may work later, unlike a file that stays because it was edited.
 */
export async function takeBackFrom(
  place: Place,
  taken: { ids: string[]; agents: readonly Agent[]; backups: string[] }
): Promise<{ left: string[]; isDone: boolean }> {
  const { ledger } = place
  const left: string[] = []
  let isDone = true
  const attempt = async (what: string, action: () => Promise<void>) => {
    try {
      await action()
    } catch (error) {
      isDone = false
      left.push(`${what}: ${messageOf(error)}`)
    }
  }

  const ids = new Set(taken.ids)
  for (const id of ids) {
    const items = ledger.sources[id]?.items ?? {}
    const [, kind, name = "", path = ""] =
      /^(\w+):([^:]*):(.+)$/s.exec(id) ?? []
    const agent = AGENTS.find((each) => each === name)
    if (kind === "instructions" && agent)
      await attempt(path, () =>
        restoreInstructions(place, { agent, path }, items)
      )
    else if (kind === "plugins" && agent) {
      const source = pluginsAt(place, agent, path)
      if (source) await attempt(path, () => removeCreated(place, source))
    } else if ((kind === "mcp" || kind === "hooks") && agent) {
      const at = placeAt(place, agent, kind, path)
      const source =
        kind === "mcp" ? mcpAt(at, agent, path) : hooksAt(at, agent, path)
      // Its ledger entries hang on the address of the file.
      if (source?.id === id)
        await attempt(path, () => removeCreated(at, source))
      else
        left.push(
          `${path}: its folder is no longer in use, look at it yourself`
        )
    } else
      await attempt(path, async () => {
        left.push(...(await takeBack(place, id)))
      })
  }
  for (const agent of taken.agents) {
    const path = ledger.ownHooks[agent]
    if (path)
      await attempt(path, () =>
        editText(place, { agent, path }, (text) =>
          removeOwnHooks(place, text, agent, path)
        )
      )
  }
  for (const path of taken.backups)
    if (!isInstructions(ledger.sources, path))
      await attempt(path, () => restoreExactly(place, path))
  return { left, isDone }
}

function isInstructions(sources: object, path: string): boolean {
  return Object.keys(sources).some(
    (id) => id.startsWith("instructions:") && id.endsWith(`:${path}`)
  )
}

/** The folders as they were at the time, also when a variable changed since. */
function placeAt(
  place: Place,
  agent: Agent,
  kind: "mcp" | "hooks",
  path: string
): Place {
  const { home } = place
  const isFirst = agent === "claude" || agent === "codex" || agent === "copilot"
  // An MCP list is found by its own path.
  if (!isFirst && kind === "mcp") return place
  const folder = !isFirst
    ? rootOfHooks(agent, path)
    : agent === "copilot" && kind === "hooks"
      ? dirname(dirname(path))
      : dirname(path)
  if (agent === "claude" && kind === "mcp")
    return {
      ...place,
      home: { ...home, claudeSettings: { folder, file: basename(path) } },
    }
  const agents = { ...home.agents, [agent]: folder }
  return { ...place, home: { ...home, agents } }
}

function mcpAt(place: Place, agent: Agent, path: string): Source | null {
  let dialect: McpDialect | null
  if (agent === "claude") dialect = claudeMcp(place)
  else if (agent === "codex") dialect = codexMcp(place)
  else if (agent === "copilot") dialect = copilotMcp(place)
  else dialect = otherMcp(place, agent, path)
  return dialect && mcpServers(place, dialect)
}

function hooksAt(place: Place, agent: Agent, path: string): Source | null {
  let files: HookFiles | null
  if (agent === "claude") files = claudeHooks(place)
  else if (agent === "codex") files = codexHooks(place)
  else if (agent === "copilot") files = copilotHooks(place)
  else files = otherHooks(place, agent, path)
  return files && hooks(place, files)
}

/** Removes the servers or hooks that we added to an agent's settings. */
async function removeCreated(place: Place, source: Source): Promise<void> {
  const items = place.ledger.sources[source.id]?.items ?? {}
  const { found, unread } = await source.scan()
  const isMissing = ([path, item]: [string, Item]) =>
    item.created && !found.has(path)
  if (unread && Object.entries(items).some(isMissing))
    throw new Refused(
      source.id.endsWith(`:${unread.file}`)
        ? unread.why
        : `${unread.file} ${unread.why}`
    )
  const operations = Object.entries(items).flatMap(([path, item]) => {
    const current = found.get(path)
    const isOurs = item.created && current?.hash === item.hash
    return isOurs ? [{ path, item, current, next: null }] : []
  })
  if (operations.length > 0) await source.commit(operations, [])
}

/**
 * When a settings file says the same as before our first change, comments
 * included, it gets its old bytes back. Otherwise it stays as it is now, without
 * our entries. One that did not exist goes when nothing is left in it.
 */
async function restoreExactly(place: Place, path: string): Promise<void> {
  const text = await readText(path)
  const backup = await readBackup(place, path)
  if (text === null || backup === undefined) return
  const isToml = path.endsWith(".toml")
  const parse = isToml ? parseToml : parseJson
  const comments = (isToml ? tomlCommentsOf : commentsOf)(text)
  const now = withoutEmptyList(path, parse(text))
  if (backup === null) {
    const isEmpty =
      comments.length === 0 &&
      isObject(now) &&
      Object.entries(now).every(
        ([key, value]) => key === "version" || isEmptyValue(compact(value))
      )
    if (isEmpty) await rm(path, { force: true })
    return
  }
  const before = decode(backup)
  const old = compact(withoutEmptyList(path, parse(before)))
  const left = compact(now)
  if (!isObject(old) || !isObject(left)) return
  const oldComments = (isToml ? tomlCommentsOf : commentsOf)(before)
  if (isDeepStrictEqual([left, comments], [old, oldComments]))
    await writeInside(dirname(path), basename(path), backup)
  // The rest of the file was never ours, so only these can be lost.
  const isBack = OUR_KEYS.every((key) => isDeepStrictEqual(left[key], old[key]))
  const name = place.ledger.backups[path]
  if (isBack && name) await place.state.dropBackup(name)
}

/** The keys of all agents' settings under which we write. */
const OUR_KEYS = [
  "mcpServers",
  "mcp_servers",
  "mcp",
  "amp.mcpServers",
  "context_servers",
  "hooks",
  "enabledPlugins",
  "extraKnownMarketplaces",
  "plugins",
  "plugin",
  CLI_NAME,
  ...Object.values(EVENT_NAMES),
]

/** OpenCode's plugins are a list, which is empty when ours are out of it. */
function withoutEmptyList(path: string, settings: unknown): unknown {
  if (!basename(path).startsWith("opencode.json") || !isObject(settings))
    return settings
  return Object.fromEntries(
    Object.entries(settings).filter(
      ([key, value]) =>
        !(
          (key === "plugin" || key === "plugins") &&
          Array.isArray(value) &&
          value.length === 0
        )
    )
  )
}

function isEmptyValue(value: unknown): boolean {
  return isObject(value) && Object.keys(value).length === 0
}

/** Without the empty lists that an edit may leave. */
function compact(value: unknown): unknown {
  if (!isObject(value)) return value
  return Object.fromEntries(
    Object.entries(value)
      .map(([key, each]) => [key, compact(each)])
      .filter(([, each]) => !isEmptyValue(each))
  )
}
