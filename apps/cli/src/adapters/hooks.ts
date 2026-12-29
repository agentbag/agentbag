import { stat } from "node:fs/promises"
import { homedir } from "node:os"
import { isAbsolute, join, relative } from "node:path"
import { isDeepStrictEqual } from "node:util"
import {
  AGENT_NAMES,
  type Agent,
  BAG_HOOKS_PLACEHOLDER,
  canonicalJson,
  HOOK_EVENTS,
  HookDef,
  type HookEvent,
  parseBagPath,
} from "@agentbag/contract"
import { identityOf, lookAt, Refused, sha256 } from "../disk.ts"
import { messageOf } from "../io.ts"
import {
  commentsOf,
  editJson,
  isObject,
  type JsonObject,
  type JsonPath,
  parseJson,
  valueAt,
} from "../json-edit.ts"
import type { Note } from "../state.ts"
import { startOf, withBagCommand } from "./run-hook.ts"
import { decode, editText, hashOf, keepCopy, readText } from "./settings.ts"
import type { Found, Outcome, Place, Scan, Source } from "./types.ts"

/** Our session hooks, which start the copy in `~/.agentbag/bin`. */
const OWN_HOOK =
  /[\\/]\.agentbag[\\/]bin[\\/](?:[^\\/]+["']?\s+hook|hook\.cmd["']?)\s+session-/

export function isOwnHook(command: string): boolean {
  return OWN_HOOK.test(command)
}

/** The names of Claude Code, which most agents take. */
export const EVENT_NAMES: Record<HookEvent, string> = {
  "session-start": "SessionStart",
  "session-end": "SessionEnd",
  "pre-tool-use": "PreToolUse",
  "post-tool-use": "PostToolUse",
  "user-prompt": "UserPromptSubmit",
  stop: "Stop",
}
const COPILOT_NAMES: Record<HookEvent, string> = {
  "session-start": "sessionStart",
  "session-end": "sessionEnd",
  "pre-tool-use": "preToolUse",
  "post-tool-use": "postToolUse",
  "user-prompt": "userPromptSubmitted",
  stop: "agentStop",
}

/** What Copilot calls the tools that Claude Code's matchers name. */
const COPILOT_TOOLS: Record<string, string> = {
  Bash: "bash|powershell",
  Read: "view",
  Write: "create",
  Edit: "edit|str_replace_editor|apply_patch",
  Grep: "grep|rg",
  Glob: "glob",
  WebFetch: "web_fetch",
  WebSearch: "web_search",
}

/** How an agent writes hooks. */
export type HookForm = {
  /** Where the lists of the events are in the file. */
  at: JsonPath
  /** It lists handlers directly; most agents group them by matcher. */
  isFlat: boolean
  events: Record<HookEvent, string>
  timeout: { key: "timeout" | "timeoutSec"; perSecond: number }
  /**
   * What it calls the tools that Claude Code's matchers name. Not set when it
   * takes those names itself.
   */
  tools?: Record<string, string>
}

export const CLAUDE_FORM: HookForm = {
  at: ["hooks"],
  isFlat: false,
  events: EVENT_NAMES,
  timeout: { key: "timeout", perSecond: 1 },
}
export const COPILOT_FORM: HookForm = {
  at: ["hooks"],
  isFlat: true,
  events: COPILOT_NAMES,
  timeout: { key: "timeoutSec", perSecond: 1 },
}

export type Native = {
  /** The event as the agent names it. */
  event: string
  matcher: string | undefined
  handler: JsonObject
}
type Located = Native & {
  file: string
  /** What its group says besides, which narrows when the hook runs. */
  condition?: string | undefined
  /** Where the handler is, and the group that holds only this one. */
  path: JsonPath
}

/** Which files of an agent hold hooks, and in which form. */
export type HookFiles = {
  agent: Agent
  /** All files that may hold hooks of the user, in order. */
  files: () => Promise<string[]>
  /** The file that new hooks go into. */
  target: string
  label: string
  form: HookForm
  /** Set when an event in one file hides the same event in another. */
  split?: {
    /** Takes the place of the form's `at`. */
    atOf: (file: string) => JsonPath
    /** The file in which a hook of this event runs. */
    fileFor: (event: string) => string
    /** Whether a hook of this event would run, and hide none, in the file. */
    isOpen: (event: string, file: string) => boolean
  }
}

/** The form of the hooks in one of the files. */
export function formIn({ form, split }: HookFiles, file: string): HookForm {
  return split ? { ...form, at: split.atOf(file) } : form
}

export function hooks(place: Place, where: HookFiles): Source {
  const { agent, target, form, split } = where
  const { isFlat } = form
  const id = `hooks:${agent}:${target}`
  const scripts = join(place.home.state, "hooks", "scripts").replaceAll(
    "\\",
    "/"
  )
  const items = () => place.ledger.sources[id]?.items ?? {}

  const read = (file: string, text: string): Located[] | string => {
    const value = parseJson(text)
    if (!isObject(value)) return "is not valid JSON"
    const { at } = formIn(where, file)
    const events = valueAt(value, at)
    if (events === undefined) return []
    if (!isObject(events)) return "has hooks in an unknown form"
    const located: Located[] = []
    for (const [event, list] of Object.entries(events)) {
      if (!Array.isArray(list)) continue
      for (const [i, group] of list.entries()) {
        if (!isObject(group)) continue
        if (isFlat) {
          const { matcher, ...handler } = group
          const path = [...at, event, i]
          located.push({ file, event, matcher: text0(matcher), handler, path })
          continue
        }
        if (!Array.isArray(group.hooks)) continue
        const condition = Object.keys(group).find(
          (key) => key !== "matcher" && key !== "hooks" && key !== "id"
        )
        for (const [j, handler] of group.hooks.entries())
          if (isObject(handler))
            located.push({
              file,
              event,
              matcher: text0(group.matcher),
              handler,
              condition,
              path: [...at, event, i, "hooks", j],
            })
      }
    }
    return located.filter(({ handler }) => !isOwnHook(commandOf(handler)))
  }

  /** The bag's form of a hook, or why it has none. */
  const toDef = (native: Native): Omit<HookDef, "name"> | string => {
    const { event: name, matcher } = native
    const handler = withBagCommand(native.handler)
    const event = HOOK_EVENTS.find((each) => form.events[each] === name)
    if (!event) return `belongs to the event ${name}, which cannot be synced`
    const { type = "command", command, timeout, timeoutSec, ...rest } = handler
    if (type !== "command" || typeof command !== "string" || command === "")
      return "is not a plain command"
    // Only shows a text while the hook runs.
    delete rest.statusMessage
    const [extra] = Object.keys(rest)
    if (extra !== undefined) return `uses "${extra}", which cannot be synced`
    const time = timeoutSec ?? timeout
    const seconds =
      typeof time === "number" ? time / form.timeout.perSecond : undefined
    return {
      event,
      command: command
        .replaceAll(scripts, BAG_HOOKS_PLACEHOLDER)
        .replaceAll(scripts.replaceAll("/", "\\"), BAG_HOOKS_PLACEHOLDER),
      ...(matcher ? { matcher } : {}),
      ...(seconds && seconds > 0 ? { timeoutSec: seconds } : {}),
    }
  }

  const toNative = (def: HookDef): Native | string => {
    const event = HOOK_EVENTS.find((each) => each === def.event)
    if (!event) return `belongs to the event ${def.event}`
    // A hook that came from this agent has its names already.
    const isOwn = isDeepStrictEqual(def.agents, [agent])
    // With Claude Code's names Copilot gives a hook that form of input too.
    const isForeign = agent === "copilot" && !isOwn
    let { matcher, timeoutSec } = def
    if (form.tools && !isOwn && matcher && matcher !== "*") {
      const names = matcher.split("|").map((tool) => form.tools?.[tool])
      if (names.includes(undefined))
        return `is for the tools ${matcher}, which have no known name here`
      matcher = names.join("|")
    }
    if (isForeign && event === "post-tool-use" && matcher)
      matcher = matcher
        .split("|")
        .map((tool) => COPILOT_TOOLS[tool] ?? tool)
        .join("|")
    // Codex refuses more than 3 seconds here.
    if (agent === "codex" && event === "session-end" && timeoutSec)
      timeoutSec = Math.min(timeoutSec, 3)
    const start = startOf(place, agent, def.command)
    if (typeof start === "string") return start
    const { key, perSecond } = form.timeout
    return {
      event: (isForeign ? EVENT_NAMES : form.events)[event],
      matcher,
      handler: {
        type: "command",
        ...(start ?? { command: expand(def.command, scripts) }),
        ...(timeoutSec === undefined ? {} : { [key]: timeoutSec * perSecond }),
      },
    }
  }

  const scan = async (): Promise<Scan> => {
    const result: Scan = {
      identity: null,
      isThere: false,
      found: new Map(),
      isUnclear: () => false,
      notes: [],
    }
    const located: (Located & { hash: string; mtimeMs: number })[] = []
    const notes: Note[] = result.notes
    let isBroken = false
    for (const file of await where.files()) {
      try {
        const text = await readText(file)
        if (text === null) continue
        const list = read(file, text)
        if (typeof list === "string") throw new Refused(list)
        const { mtimeMs } = await stat(file)
        for (const each of list)
          located.push({ ...each, hash: nativeHash(each), mtimeMs })
        // Without this list the file was made anew, and nobody removed a hook.
        if (file === target || split)
          result.isThere ||= isObject(
            valueAt(parseJson(text), formIn(where, file).at)
          )
      } catch (error) {
        isBroken = true
        const why = messageOf(error)
        result.unread = { file, why }
        notes.push({ kind: "skipped", what: file, why })
      }
    }
    if (isBroken) result.isThere = false
    result.identity = await identityOf(place.home.agents[agent])

    const known = new Map(
      Object.entries(items()).map(([path, item]) => [item.hash, path])
    )
    const strangers: typeof located = []
    for (const each of located) {
      const path = known.get(each.hash)
      const item = path === undefined ? undefined : items()[path]
      if (path === undefined || !item) strangers.push(each)
      else if (!result.found.has(path))
        result.found.set(path, {
          path,
          entry: item.entry,
          bytes: Buffer.from(place.ledger.files[path]?.text ?? ""),
          hash: each.hash,
          mtimeMs: each.mtimeMs,
          key: item.key,
          read: item.read,
        })
    }
    const gone = Object.entries(items()).filter(
      ([path]) => !result.found.has(path)
    )
    for (const each of strangers) {
      const what = `hook ${each.event} (${each.file})`
      const active = split?.fileFor(each.event) ?? each.file
      if (active !== each.file) {
        const why = `is one that ${AGENT_NAMES[agent]} does not run, because ${active} has hooks for the same event`
        notes.push({ kind: "skipped", what, why })
        continue
      }
      const def = each.condition
        ? `uses "${each.condition}", which cannot be synced`
        : toDef(each)
      if (typeof def === "string") {
        notes.push({ kind: "skipped", what, why: def })
        continue
      }
      const local = await localFile(String(def.command), place)
      if (local) {
        const why = `runs ${local}, which is only on this machine. Move it to ${scripts}`
        notes.push({ kind: "skipped", what, why })
        continue
      }
      // One hook of an event gone and one new: that is the same hook, edited.
      const sameEvent = ({ event }: { event: string }) => event === each.event
      const [edited, ...others] = gone.filter(([, item]) =>
        sameEvent({ event: item.key ?? "" })
      )
      const isEdit =
        edited !== undefined &&
        others.length === 0 &&
        strangers.filter(sameEvent).length === 1
      const found = isEdit
        ? editedHook(place, edited[0], edited[1].read, def)
        : newHook(agent, def)
      result.found.set(found.path, {
        ...found,
        hash: each.hash,
        mtimeMs: each.mtimeMs,
        key: each.event,
        read: canonicalJson(def),
      })
    }
    return result
  }

  return {
    id,
    agent,
    label: where.label,
    belongs: (path) => parseBagPath(path)?.kind === "hook",
    takes: (_, bytes) => {
      const agents = readHook(bytes)?.agents
      return !agents || agents.includes(agent)
    },
    scan,

    async commit(operations) {
      const outcomes = new Map<string, Outcome>()
      for (const { path, current, item, next, isOwn } of operations) {
        const old = current?.hash ?? item?.hash
        try {
          const def = next && readHook(next.bytes)
          if (next && !def) {
            const why = "is of a kind this version does not know"
            outcomes.set(path, { kind: "unsupported", why })
            continue
          }
          const native = def ? toNative(def) : null
          if (typeof native === "string" || (def && isOwnHook(def.command))) {
            const why =
              typeof native === "string" ? native : "is a hook of this tool"
            outcomes.set(path, { kind: "unsupported", why })
            continue
          }
          const here = await fileWith(old)
          if (here && isOwn) await keepCopy(place, { agent, path: here })
          const base = place.home.agents[agent]
          const replace = (file: string, by: Native | null) =>
            editText(place, { agent, path: file, base }, (text) =>
              replaceHook(text, old, by, file)
            )
          // Another event may have to go into another file.
          const isSameEvent = native?.event === (current ?? item)?.key
          const file =
            here && (isSameEvent || !native)
              ? here
              : ((native && split?.fileFor(native.event)) ?? here ?? target)
          if (here && here !== file) await replace(here, null)
          await replace(file, native)
          outcomes.set(path, {
            kind: "done",
            hash: native ? nativeHash(native) : "",
            ...(native ? { key: native.event } : {}),
            ...(native ? { read: canonicalJson(toDef(native)) } : {}),
          })
        } catch (error) {
          outcomes.set(path, { kind: "refused", why: messageOf(error) })
        }
      }
      return outcomes
    },
  }

  /** The file that holds a hook now. */
  async function fileWith(
    hash: string | undefined
  ): Promise<string | undefined> {
    if (hash)
      for (const file of await where.files()) {
        const list = read(file, (await readText(file)) ?? "")
        if (typeof list === "string") continue
        if (list.some((each) => nativeHash(each) === hash)) return file
      }
    return undefined
  }

  function replaceHook(
    text: string,
    old: string | undefined,
    native: Native | null,
    file: string
  ): string {
    const list = read(file, text)
    if (typeof list === "string") throw new Refused(list)
    const form = formIn(where, file)
    const there = list.find((each) => nativeHash(each) === old)
    if (!there) return native ? addHook(text, native, form) : text
    if (
      native &&
      native.event === there.event &&
      (isFlat || (native.matcher ?? "") === (there.matcher ?? ""))
    ) {
      const { matcher, handler } = native
      const value = isFlat && matcher ? { matcher, ...handler } : handler
      return editJson(text, there.path, value)
    }
    const removed = removeAt(text, there.path)
    return native ? addHook(removed, native, form) : removed
  }
}

export function addHook(
  text: string,
  { event, matcher, handler }: Native,
  { at, isFlat }: HookForm
): string {
  const value = parseJson(text)
  if (!isObject(value)) throw new Refused("is not valid JSON")
  let result = text
  if (isFlat && Object.keys(value).length === 0)
    result = editJson(result, ["version"], 1)
  const events = valueAt(value, at)
  if (events !== undefined && !isObject(events))
    throw new Refused("has hooks in an unknown form")
  const list = valueAt(value, [...at, event])
  if (list !== undefined && !Array.isArray(list))
    throw new Refused("has hooks in an unknown form")
  const filter = matcher ? { matcher } : {}
  const entry = isFlat
    ? { ...filter, ...handler }
    : { ...filter, hooks: [handler] }
  return Array.isArray(list)
    ? editJson(result, [...at, event, list.length], entry)
    : editJson(result, [...at, event], [entry])
}

/** Removes a handler, and what this leaves empty around it. */
function removeAt(text: string, path: JsonPath): string {
  let result = editJson(text, path, undefined)
  for (let length = path.length - 1; length > 0; length--) {
    const parent = path.slice(0, length)
    const value = valueAt(parseJson(result), parent)
    // A group whose list of handlers is gone is only a matcher for nothing.
    const isGroup = isObject(value) && path[length] === "hooks"
    const isEmpty =
      (Array.isArray(value) && value.length === 0) ||
      (isObject(value) && Object.keys(value).length === 0)
    if (!isGroup && !isEmpty) break
    const next = editJson(result, parent, undefined)
    // An empty list with a comment of the user in it stays.
    if (!isGroup && commentsOf(next).length < commentsOf(result).length) break
    result = next
  }
  return result
}

/** Whether a file has exactly these hooks of ours. */
export function hasExactly(
  text: string,
  natives: Native[],
  { at, isFlat }: HookForm
): boolean {
  const events = valueAt(parseJson(text), at)
  if (!isObject(events)) return false
  const own: string[] = []
  for (const [event, list] of Object.entries(events))
    for (const group of Array.isArray(list) ? list : []) {
      if (!isObject(group)) continue
      const { matcher, ...flat } = group
      const handlers: unknown = isFlat ? [flat] : group.hooks
      for (const handler of Array.isArray(handlers) ? handlers : [])
        if (isObject(handler) && isOwnHook(commandOf(handler)))
          own.push(nativeHash({ event, matcher: text0(matcher), handler }))
    }
  const wanted = natives.map(nativeHash)
  return isDeepStrictEqual(own.sort(), wanted.sort())
}

/** Puts our own hook into an agent's file, or takes it out again. */
export function setOwnHooks(
  text: string,
  natives: Native[],
  form: HookForm
): string {
  let result = text
  for (;;) {
    const path = findOwn(result, form)
    if (!path) break
    result = removeAt(result, path)
  }
  for (const native of natives) result = addHook(result, native, form)
  return result
}

/** Names the current Node in the handlers that start it for a script of the bag. */
export function renewNode(
  text: string,
  node: string,
  { at, isFlat }: HookForm
): string {
  const events = valueAt(parseJson(text), at)
  if (!isObject(events)) return text
  let result = text
  for (const [event, list] of Object.entries(events))
    for (const [i, group] of (Array.isArray(list) ? list : []).entries()) {
      const handlers: unknown = isFlat ? [group] : valueAt(group, ["hooks"])
      for (const [j, handler] of Array.isArray(handlers)
        ? handlers.entries()
        : []) {
        if (!isObject(handler) || !Array.isArray(handler.args)) continue
        if (withBagCommand(handler) === handler) continue
        const path = [...at, event, i, ...(isFlat ? [] : ["hooks", j])]
        const key = handler.exec === undefined ? "command" : "exec"
        if (handler[key] !== node)
          result = editJson(result, [...path, key], node)
      }
    }
  return result
}

function findOwn(text: string, { at, isFlat }: HookForm): JsonPath | undefined {
  const events = valueAt(parseJson(text), at)
  if (!isObject(events)) return undefined
  for (const [event, list] of Object.entries(events))
    if (Array.isArray(list))
      for (const [i, group] of list.entries()) {
        const handlers: unknown = isFlat ? [group] : valueAt(group, ["hooks"])
        if (!Array.isArray(handlers)) continue
        const j = handlers.findIndex(
          (each) => isObject(each) && isOwnHook(commandOf(each))
        )
        if (j >= 0)
          return isFlat ? [...at, event, i] : [...at, event, i, "hooks", j]
      }
  return undefined
}

function text0(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined
}

function commandOf(handler: JsonObject): string {
  const { command, exec, args } = handler
  const rest = Array.isArray(args) ? args : []
  return [command, exec, ...rest]
    .filter((part) => typeof part === "string")
    .join(" ")
}

function nativeHash({ event, matcher, handler }: Native): string {
  // The place of Node is not part of what a hook is.
  const plain = withBagCommand(handler)
  return hashOf({ event, matcher: matcher ?? "", handler: plain })
}

function readHook(bytes: Uint8Array): HookDef | undefined {
  try {
    return HookDef.safeParse(JSON.parse(decode(bytes))).data
  } catch {
    return undefined
  }
}

function newHook(agent: Agent, def: Omit<HookDef, "name">): BagFile {
  // The same hook gets the same name on every machine.
  const hash = hashOf({ agent, ...def }).slice(0, 8)
  const name = `${def.event}-${hash}`
  return fileOf(`hooks/${name}.json`, { ...def, name, agents: [agent] })
}

/** The bag's hook with what the user changed in one agent's settings. */
function editedHook(
  place: Place,
  path: string,
  read: string | undefined,
  now: Omit<HookDef, "name">
): BagFile {
  const bag = readHook(Buffer.from(place.ledger.files[path]?.text ?? ""))
  if (!bag)
    return fileOf(path, { ...now, name: parseBagPath(path)?.name ?? "" })
  const base: unknown = read ? JSON.parse(read) : {}
  const merged: Record<string, unknown> = { ...bag }
  for (const key of ["event", "matcher", "command", "timeoutSec"] as const) {
    const before = isObject(base) ? base[key] : undefined
    if (before === now[key]) continue
    if (now[key] === undefined) delete merged[key]
    else merged[key] = now[key]
  }
  return fileOf(path, merged)
}

function fileOf(path: string, value: unknown): BagFile {
  const bytes = Buffer.from(canonicalJson(value))
  const entry = { sha256: sha256(bytes), size: bytes.length }
  return { path, entry, bytes }
}

type BagFile = Pick<Found, "path" | "entry" | "bytes">

/** Puts the real folder into a command, quoted when a shell would split it. */
function expand(command: string, scripts: string): string {
  if (/^[\w./:-]+$/.test(scripts))
    return command.replaceAll(BAG_HOOKS_PLACEHOLDER, scripts)
  let quote = ""
  let result = ""
  for (let i = 0; i < command.length; i++) {
    const char = command.charAt(i)
    if (!command.startsWith(BAG_HOOKS_PLACEHOLDER, i)) {
      if (quote ? char === quote : char === '"' || char === "'")
        quote = quote ? "" : char
      result += char
      continue
    }
    const rest = command.slice(i + BAG_HOOKS_PLACEHOLDER.length)
    const tail = quote ? "" : (/^[^\s"';&|<>()]*/.exec(rest)?.[0] ?? "")
    result += quote ? scripts : `"${scripts}${tail}"`
    i += BAG_HOOKS_PLACEHOLDER.length + tail.length - 1
  }
  return result
}

/** A file in the home folder that a command names and that is not synced. */
async function localFile(
  command: string,
  place: Place
): Promise<string | undefined> {
  const words = command.match(/"[^"]*"|'[^']*'|[^\s"']+/g) ?? []
  for (const word of words) {
    const path = word
      .replace(/^["']|["']$/g, "")
      .replace(
        /^(?:~|\$HOME|\$\{HOME\}|%USERPROFILE%|\$env:USERPROFILE)(?=[\\/])/i,
        place.home.root
      )
    if (!isAbsolute(path)) continue
    const inHome = [place.home.root, homedir()].some((home) => {
      const way = relative(home, path)
      return way !== "" && !way.startsWith("..") && !isAbsolute(way)
    })
    // A program that was installed for this user is found by its own means.
    if (inHome && (await lookAt(path))?.isFile()) return path
  }
  return undefined
}
