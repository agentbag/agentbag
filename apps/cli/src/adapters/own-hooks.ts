import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import {
  AGENTS,
  type Agent,
  CLI_NAME,
  SKILL_UPDATE_AGENTS,
} from "@agentbag/contract"
import { Refused, readIfThere, writeInside } from "../disk.ts"
import {
  editJson,
  type JsonObject,
  type JsonPath,
  parseJson,
  valueAt,
} from "../json-edit.ts"
import { claudeHooks } from "./claude.ts"
import { codexHooks } from "./codex.ts"
import { copilotHooks } from "./copilot.ts"
import {
  formIn,
  type HookFiles,
  hasExactly,
  type Native,
  renewNode,
  setOwnHooks,
} from "./hooks.ts"
import { otherHooks } from "./others.ts"
import {
  commandShell,
  installRunner,
  quote,
  shellRefusal,
  windowsLauncher,
} from "./run-hook.ts"
import { editText, readText } from "./settings.ts"
import type { Place } from "./types.ts"

function hookFilesOf(place: Place, agent: Agent): HookFiles | null {
  if (agent === "claude") return claudeHooks(place)
  if (agent === "codex") return codexHooks(place)
  return agent === "copilot" ? copilotHooks(place) : otherHooks(place, agent)
}

/**
 * Agents whose hooks have a form that we use for our own hook only: the values
 * it has in their file, by path.
 */
const OWN_VALUES: Partial<
  Record<
    Agent,
    {
      file: string
      valuesOf: (start: JsonObject, end: JsonObject) => Value[]
    }
  >
> = {
  antigravity: {
    file: "hooks.json",
    // It names no event for the end of a session: its `Stop` ends each answer.
    valuesOf: (start) => [[[CLI_NAME], { SessionStart: [start] }]],
  },
  kiro: {
    // The file is ours alone.
    file: `hooks/${CLI_NAME}.json`,
    valuesOf: (start, end) => [
      [["version"], "v1"],
      [
        ["hooks"],
        [
          kiroHook(CLI_NAME, "SessionStart", start),
          kiroHook(`${CLI_NAME}-end`, "SessionEnd", end),
        ],
      ],
    ],
  },
}
type Value = [JsonPath, unknown]

function kiroHook(name: string, trigger: string, handler: JsonObject) {
  const { timeout, ...action } = handler
  return { name, trigger, timeout, action }
}

/** The file of our own hook. */
function ownFileOf({ form, split, target }: HookFiles): string {
  return split?.fileFor(form.events["session-start"]) ?? target
}

/** Whether the start of a session of this agent brings the bag up to date. */
export function startsSync(place: Place, agent: Agent): boolean {
  return hasHooks(place, agent) && !shellRefusal(place, agent)
}

const hasHooks = (place: Place, agent: Agent) =>
  agent in OWN_VALUES || hookFilesOf(place, agent) !== null

/** Why an agent that has hooks gets none of ours here. */
export const ownHookRefusal = (place: Place, agent: Agent) =>
  hasHooks(place, agent) ? shellRefusal(place, agent) : null

/**
 * Keeps a copy of the tool for the hooks, since `npx` leaves none that stays.
 */
export async function installSelf(place: Place): Promise<void> {
  const { io, home } = place
  const bytes = await readFile(io.script)
  const old = await readIfThere(join(home.state, "bin", "agentbag.mjs"))
  if (!old?.equals(bytes))
    await writeInside(home.state, "bin/agentbag.mjs", bytes)
  await installRunner(place)
  for (const agent of ["claude", "copilot"] as const) {
    const files = hookFilesOf(place, agent)
    const base = home.agents[agent]
    // A file that cannot be read is reported where its hooks are.
    for (const path of (await files?.files()) ?? [])
      await editText(place, { agent, path, base }, (text) =>
        files ? renewNode(text, io.node, formIn(files, path)) : text
      ).catch(() => {})
  }
  // Earlier versions wrote a line there that is not safe.
  for (const agent of AGENTS) {
    const path = place.ledger.ownHooks[agent]
    if (path && shellRefusal(place, agent))
      await editText(place, { agent, path, base: home.agents[agent] }, (text) =>
        removeOwnHooks(place, text, agent, path)
      ).catch(() => {})
  }
}

const START_SECONDS = 10
/** Codex allows no more at the end of a session. */
const END_SECONDS = 3

/** Starts Node for a shell. It takes the name of one of our session hooks. */
const LAUNCHER = "bin/hook.cmd"

/**
 * An agent starts a hook in the folder of the session, where a repository may
 * have a program called `node`. So Node has its full path, and no shell comes
 * between where the agent can do without one.
 */
function handlerOf(place: Place, agent: Agent, event: string, node: string) {
  const { io, home } = place
  const program = join(home.state, "bin", "agentbag.mjs")
  const args = [program, "hook", event]
  const seconds = event === "session-start" ? START_SECONDS : END_SECONDS
  if (agent === "claude")
    return { type: "command", command: node, args, timeout: seconds }
  if (agent === "copilot")
    return { type: "command", exec: node, args, timeoutSec: seconds }
  // The others use a shell: PowerShell or `cmd`, which quote the path of a
  // program in different ways. This line means the same to both.
  const launcher = join(home.state, ...LAUNCHER.split("/"))
  const command =
    io.platform === "win32"
      ? `${commandShell(io.env)} /d /c "${launcher}" ${event}`
      : `${quote(node)} ${quote(program)} hook ${event}`
  return { type: "command", command, timeout: seconds }
}

async function installLauncher({ io, home }: Place): Promise<void> {
  const bytes = Buffer.from(windowsLauncher(io.node, "hook %1"))
  await writeInside(home.state, LAUNCHER, bytes)
}

function ownHooks(place: Place, files: HookFiles, node: string): Native[] {
  const { agent, form, split } = files
  const { events, timeout } = form
  const start = handlerOf(place, agent, "session-start", node)
  // Only these three say after a session what happened in it. The others only
  // send what changed.
  const isFirst: readonly string[] = SKILL_UPDATE_AGENTS
  if (!isFirst.includes(agent)) {
    const own = (event: string, handler: JsonObject, seconds: number) => ({
      event,
      matcher: undefined,
      handler: { ...handler, [timeout.key]: seconds * timeout.perSecond },
    })
    const end = events["session-end"]
    const first = own(events["session-start"], start, START_SECONDS)
    // In another file than the user's hooks of this event it would hide them.
    if (split && !split.isOpen(end, ownFileOf(files))) return [first]
    const push = handlerOf(place, agent, "session-push", node)
    return [first, own(end, push, END_SECONDS)]
  }
  return [
    {
      event: events["session-start"],
      matcher: form.isFlat ? undefined : "startup|resume",
      handler: start,
    },
    {
      event: events["session-end"],
      matcher: undefined,
      handler: handlerOf(place, agent, "session-end", node),
    },
  ]
}

function ownValues(place: Place, agent: Agent, node: string) {
  const own = OWN_VALUES[agent]
  if (!own) return null
  const base = place.home.agents[agent]
  return {
    target: join(base, ...own.file.split("/")),
    values: own.valuesOf(
      handlerOf(place, agent, "session-start", node),
      handlerOf(place, agent, "session-push", node)
    ),
  }
}

export async function installOwnHooks(
  place: Place,
  agent: Agent
): Promise<void> {
  const { io, home, ledger } = place
  const why = ownHookRefusal(place, agent)
  if (why) throw new Refused(why)
  const own = ownValues(place, agent, io.node)
  const files = hookFilesOf(place, agent)
  const target = own?.target ?? (files && ownFileOf(files))
  if (!target) return
  const usesNode = agent === "claude" || agent === "copilot"
  if (!usesNode && io.platform === "win32") await installLauncher(place)
  const base = home.agents[agent]
  // The user has moved the hooks of this event to another file.
  const old = ledger.ownHooks[agent]
  if (files?.split && old && old !== target)
    await editText(place, { agent, path: old, base }, (text) =>
      setOwnHooks(text, [], formIn(files, old))
    )
  await editText(place, { agent, path: target, base }, (text) => {
    if (own) return setValues(text, own.values)
    if (!files) return text
    const natives = ownHooks(place, files, io.node)
    const form = formIn(files, target)
    // Writing them again would give the same hooks in another place.
    return hasExactly(text, natives, form)
      ? text
      : setOwnHooks(text, natives, form)
  })
  ledger.ownHooks[agent] = target
  ledger.node = io.node
}

function setValues(text: string, values: Value[]): string {
  return values.reduce(
    (result, [path, value]) =>
      isDeepStrictEqual(valueAt(parseJson(result), path), value)
        ? result
        : editJson(result, path, value),
    text
  )
}

/** Also true for an agent that has no hooks: nothing is missing there. */
export async function hasOwnHooks(place: Place, agent: Agent) {
  const why = ownHookRefusal(place, agent)
  if (why) throw new Refused(`the session hook ${why}`)
  const node = place.ledger.node ?? place.io.node
  const own = ownValues(place, agent, node)
  const files = hookFilesOf(place, agent)
  const target = own?.target ?? (files && ownFileOf(files))
  if (!target) return true
  const text = (await readText(target).catch(() => null)) ?? ""
  if (own) return own.values.length > 0 && setValues(text, own.values) === text
  return (
    !files ||
    hasExactly(text, ownHooks(place, files, node), formIn(files, target))
  )
}

export function removeOwnHooks(
  place: Place,
  text: string,
  agent: Agent,
  path: string
): string {
  // Our hook may be in there, and nobody would find it later.
  if (parseJson(text) === undefined) throw new Refused("is not valid JSON")
  const own = ownValues(place, agent, place.io.node)
  if (own)
    return own.values.reduce(
      (result, [path]) => editJson(result, path, undefined),
      text
    )
  const files = hookFilesOf(place, agent)
  return files ? setOwnHooks(text, [], formIn(files, path)) : text
}
