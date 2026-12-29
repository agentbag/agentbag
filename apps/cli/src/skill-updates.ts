import * as fs from "node:fs/promises"
import { join } from "node:path"
import {
  type Change,
  type FileEntry,
  fileEntry,
  isIgnoredPath,
  isSafePath,
  isUnknownEntry,
  type MeResponse,
  OWN_SOURCE,
  PLAN_LIMITS,
  PLANS,
  type SkillUpdateAgent,
  sameEntry,
} from "@agentbag/contract"
import type { Place } from "./adapters/types.ts"
import type { Scans } from "./changes.ts"
import { ApiFailure, type Client } from "./client.ts"
import { runStep } from "./commands/sync.ts"
import { readTree, sha256, writeInside } from "./disk.ts"
import { checkResult, Rejected, type SkillFiles } from "./guard.ts"
import { CODEX_PROVIDER, readyAgent, runAgent } from "./headless.ts"
import { AGENT_NAMES } from "./home.ts"
import { clean, type Ended, type Io, messageOf, UserError } from "./io.ts"
import { open, signedIn, withLock, withMachine } from "./open.ts"
import {
  type Config,
  type Credential,
  type Lock,
  type Session,
  type SkillUpdateState,
  type State,
  takeLock,
} from "./state.ts"
import { type Machine, pushWhole, scan } from "./sync.ts"
import {
  excerptOf,
  providerOf,
  readTranscript,
  skillsOf,
} from "./transcript.ts"

const MOST_SKILLS = 2
const MAX_TRANSCRIPT = 50 * 1024 * 1024
const EXCERPT = "session.txt"
/** How often a run looks whether the user has said no, here and there. */
const LOOK_MS = 1_000
const ASK_SERVER_EVERY = 15

/**
 * Keeps what the server says about the setting, for `status` as well. The
 * sessions from before it was turned on go: nobody agreed to a look at them.
 */
export async function rememberSetting(
  state: State,
  me: MeResponse,
  lock: Lock
): Promise<SkillUpdateState> {
  const wasOn = isOn(await state.skillUpdates())
  await state.saveSkillUpdates(settingOf(me), lock)
  const now = await state.skillUpdates()
  if (!wasOn || !isOn(now)) await state.removeSessions()
  return now
}

type Setting = Pick<SkillUpdateState, "setting" | "isOnPlan">

function settingOf({ plan, skillUpdates }: MeResponse): Setting {
  const known = PLANS.find((each) => each === plan)
  const isOnPlan = known !== undefined && PLAN_LIMITS[known].skillUpdates
  return { setting: skillUpdates ?? null, isOnPlan }
}

export function isOn({ setting, isOnPlan }: Setting): boolean {
  return isOnPlan && setting?.enabled === true
}

export function startsToday({ starts }: SkillUpdateState, now: number): number {
  return starts?.day === dayOf(now) ? starts.count : 0
}

const dayOf = (now: number) => new Date(now).toISOString().slice(0, 10)

/**
 * Asks for the setting after a sync, and says whether an ended session waits
 * for the agent.
 */
export async function isWorkWaiting(machine: Machine): Promise<boolean> {
  const { place, client, lock } = machine
  const { state, io } = place
  const me = await client.me()
  if (!isOn(await rememberSetting(state, me, lock)) || me.machine.readOnly)
    return false
  return (await state.sessions(io.now())).length > 0
}

/** The user has said no since the run began, on this machine or elsewhere. */
class SaidNo extends Error {}

/**
 * Lets the user's agent improve the user's own skills that an earlier session
 * used, one session each time. It runs on its own in the background.
 */
export async function updateSkills(io: Io): Promise<void> {
  const opened = await open(io)
  const { place, config, credential } = opened
  const { state } = place
  if (!config.consent || !config.bag || !credential) return
  const client = signedIn(io, opened)

  const lock = await takeLock(state.runFolder)
  if (!lock) return
  try {
    await clear(state.runFolder)
    await updateFromOldest(io, { place, config, credential, client })
  } finally {
    await clear(state.runFolder)
    await lock.release()
    // Only when it is empty: another run may have begun.
    await fs.rmdir(state.runFolder).catch(() => {})
    await state.removeIfGone()
  }
}

/** Removes what a run left, but not the lock. */
async function clear(folder: string): Promise<void> {
  const names = await fs.readdir(folder).catch(() => [])
  for (const name of names)
    if (name !== "lock")
      await fs.rm(join(folder, name), {
        recursive: true,
        force: true,
        maxRetries: 10,
      })
}

type Here = {
  place: Place
  config: Config
  credential: Credential
  client: Client
}

async function updateFromOldest(io: Io, here: Here): Promise<void> {
  const { state } = here.place
  const save = (changes: Partial<SkillUpdateState>) =>
    withLock(io, (lock) => state.saveSkillUpdates(changes, lock))
  for (const session of await state.sessions(io.now())) {
    const known = await state.skillUpdates()
    if (!known.setting || !hasStartLeft(io, known, known.setting.dailyCap))
      return
    // Each session is looked at once, whatever comes of it.
    await state.removeSession(session.id)
    if (!known.setting.agents.includes(session.agent)) continue
    if (here.config.off.includes(session.agent)) continue
    if ("why" in (await readyAgent(io, session.agent))) continue
    const skills = await skillsToUpdate(here, session)

    const messages: string[] = []
    for (const skill of skills) {
      const program = await allowStart(io, here, session.agent)
      if (!program) return
      messages.push(await updateOne(io, here, session, program, skill))
      const at = new Date(io.now()).toISOString()
      await save({ last: { at, message: messages.join(" ") } })
    }
    if (skills.length > 0) return
  }
}

const hasStartLeft = (io: Io, known: SkillUpdateState, cap: number) =>
  startsToday(known, io.now()) < cap

/**
 * Asks everything again before an agent starts, and counts the start. Gives the
 * agent's program, or `null` when it may not start any more today.
 */
async function allowStart(
  io: Io,
  here: Here,
  agent: SkillUpdateAgent
): Promise<string | null> {
  const { dailyCap } = await askServer(here, agent)
  const ready = await readyAgent(io, agent)
  if ("why" in ready) return null
  const { state } = here.place
  return withLock(io, async (lock) => {
    await lookHere(here)
    const known = await state.skillUpdates()
    if (!hasStartLeft(io, known, dailyCap)) return null
    const day = dayOf(io.now())
    const count = startsToday(known, io.now()) + 1
    await state.saveSkillUpdates({ starts: { day, count } }, lock)
    return ready.file
  })
}

/** Throws `SaidNo` after an uninstall, a sign-out or a turning off here. */
async function lookHere({ place, config, credential }: Here): Promise<void> {
  const { state } = place
  if (!(await state.exists())) throw new SaidNo()
  const now = await state.config()
  const isSame =
    now.consent !== null &&
    now.bag?.id === config.bag?.id &&
    (await state.credential())?.token === credential.token
  if (!isSame || !isOn(await state.skillUpdates())) throw new SaidNo()
}

/** The same, and asks the server too: the website can turn it off. */
async function askServer(here: Here, agent: SkillUpdateAgent) {
  await lookHere(here)
  const me = await here.client.me().catch((error) => {
    const isSignedOut =
      error instanceof ApiFailure && error.code === "unauthorized"
    throw isSignedOut ? new SaidNo() : error
  })
  const now = settingOf(me)
  if (!isOn(now) || !now.setting?.agents.includes(agent) || me.machine.readOnly)
    throw new SaidNo()
  return now.setting
}

/** Runs an agent, and stops it with all it started once the user says no. */
async function whileAllowed(
  io: Io,
  here: Here,
  agent: SkillUpdateAgent,
  run: (signal: AbortSignal) => Promise<Ended>
): Promise<Ended> {
  const controller = new AbortController()
  let isOver = false
  const watch = async () => {
    for (let look = 1; ; look++) {
      await io.sleep(LOOK_MS)
      if (isOver) return
      try {
        await (look % ASK_SERVER_EVERY === 0
          ? askServer(here, agent)
          : lookHere(here))
      } catch (error) {
        // Without an answer it goes on: it is asked again before the push.
        if (!(error instanceof SaidNo)) continue
        controller.abort()
        return
      }
    }
  }
  void watch()
  try {
    return await run(controller.signal)
  } finally {
    isOver = true
  }
}

type Skill = {
  name: string
  files: Map<string, { bytes: Uint8Array; exec: boolean; entry: FileEntry }>
  excerpt: string
}

/**
 * The user's own skills that a session used, as they are here and in the bag. A
 * pack's skill is one of them once the user has changed it.
 */
async function skillsToUpdate(
  { place, config, client }: Here,
  { agent, transcript }: Session
): Promise<Skill[]> {
  const stats = await fs.stat(transcript).catch(() => null)
  if (!stats?.isFile() || stats.size > MAX_TRANSCRIPT || !config.bag) return []
  const text = await fs.readFile(transcript, "utf8")
  // The user may name another provider only when starting Codex.
  if ((providerOf(agent, text) ?? CODEX_PROVIDER) !== CODEX_PROVIDER) return []
  const pieces = readTranscript(agent, text, place.home)
  const names = skillsOf(pieces)
  if (names.length === 0) return []

  const { files } = await client.resolved(config.bag.id)
  const entries = new Map<string, FileEntry>()
  const own = new Set<string>()
  for (const [path, file] of Object.entries(files)) {
    if (isUnknownEntry(file)) continue
    entries.set(path, fileEntry(file))
    if (file.source === OWN_SOURCE) own.add(path.split("/", 2).join("/"))
  }
  const { scans } = await scan({ place, config })
  const skills: Skill[] = []
  for (const name of names) {
    if (skills.length === MOST_SKILLS) break
    if (!own.has(`skills/${name}`)) continue
    const copy = syncedCopy(scans, name, entries)
    const excerpt = copy && excerptOf(pieces, name)
    if (excerpt) skills.push({ name, files: copy, excerpt })
  }
  return skills
}

/** A skill's files, or `null` when a place here has others than the bag. */
function syncedCopy(
  scans: Scans,
  name: string,
  entries: Map<string, FileEntry>
): Skill["files"] | null {
  const prefix = `skills/${name}/`
  const wanted = [...entries].filter(([path]) => path.startsWith(prefix))
  let files: Skill["files"] | null = null
  for (const { source, scan: each } of scans.values()) {
    if (!source.belongs(prefix)) continue
    const found = [...each.found].filter(([path]) => path.startsWith(prefix))
    const isSame =
      found.length === wanted.length &&
      wanted.every(([path, entry]) => {
        const here = each.found.get(path)
        return here !== undefined && sameEntry(here.entry, entry)
      })
    if (!isSame) return null
    files = new Map(
      found.map(([path, { bytes, entry }]) => [
        path.slice(prefix.length),
        { bytes, entry, exec: entry.exec === true },
      ])
    )
  }
  return files?.has("SKILL.md") ? files : null
}

/** One run of the agent. Gives what `status` says about it. */
async function updateOne(
  io: Io,
  here: Here,
  { agent }: Session,
  program: string,
  skill: Skill
): Promise<string> {
  const { name } = skill
  const { state, maxFileBytes } = here.place
  try {
    const work = join(state.runFolder, "work")
    await clear(state.runFolder)
    for (const [path, { bytes, exec }] of skill.files)
      await writeInside(work, `${name}/${path}`, bytes, { exec })
    const excerpt = Buffer.from(skill.excerpt)
    await writeInside(work, EXCERPT, excerpt, { isPrivate: true })

    const ended = await whileAllowed(io, here, agent, (signal) =>
      runAgent(io, agent, program, work, name, signal)
    )
    if (ended === "stopped") throw new SaidNo()
    if (ended === "timeout") throw new Rejected("the agent took too long")
    if (ended === "failed") throw new Rejected("the agent ended with an error")
    await refuseOthers(state.runFolder, name, sha256(excerpt))
    const tree = await readTree(join(work, name), {
      platform: io.platform,
      maxFileBytes,
      accept: (path) => {
        const full = `skills/${name}/${path}`
        if (isIgnoredPath(full)) return null
        return isSafePath(full) || "has a name that not every system allows"
      },
    })
    const changed = checkResult(skill.files, tree, maxFileBytes)
    if (changed.size === 0) return `${name}: nothing to change.`
    const why = await apply(io, here, agent, skill, changed)
    if (why) throw new Rejected(why)
    return `${name}: updated.`
  } catch (error) {
    if (error instanceof SaidNo) throw error
    await lookHere(here)
    const why = clean(messageOf(error))
    return `${name}: the update by ${AGENT_NAMES[agent]} was discarded, ${why}.`
  }
}

/** The agent may change the skill's folder and nothing around it. */
async function refuseOthers(folder: string, name: string, excerpt: string) {
  const entries = await fs.readdir(folder, {
    recursive: true,
    withFileTypes: true,
  })
  const skill = join(folder, "work", name)
  for (const entry of entries) {
    if (entry.isDirectory()) continue
    const path = join(entry.parentPath, entry.name)
    if (path === join(folder, "lock")) continue
    if (path.startsWith(join(skill, "/"))) continue
    const isExcerpt = path === join(folder, "work", EXCERPT)
    if (isExcerpt && sha256(await fs.readFile(path)) === excerpt) continue
    throw new Rejected("it wrote outside the skill")
  }
}

/**
 * Stores the change as a version of the bag and brings it here with a pull, so
 * it is written as any other. A text is the reason why it was not taken.
 */
function apply(
  io: Io,
  here: Here,
  agent: SkillUpdateAgent,
  { name, files }: Skill,
  changed: SkillFiles
): Promise<string | null> {
  return withMachine(io, async (machine) => {
    // What the user changed in the meantime goes first, and it wins.
    await runStep(machine, "sync")
    const before = entriesOf(name, files)
    const now = await entriesHere(machine, name)
    if (!now || !isSame(now, before))
      return "the skill was changed in the meantime"

    const bytes = new Map<string, Uint8Array>()
    const changes: Change[] = [...changed].map(([path, file]) => {
      const entry = fileEntry({
        sha256: sha256(file.bytes),
        size: file.bytes.length,
        exec: files.get(path)?.entry.exec,
      })
      bytes.set(entry.sha256, file.bytes)
      return { path: `skills/${name}/${path}`, op: "put", ...entry }
    })
    // The last look before it leaves this machine.
    await askServer(here, agent)
    const message = `Updated ${name} after a session`
    const about = { message, kind: "agent" as const }
    const why = await pushWhole(machine, changes, bytes, about)
    if (why !== null) return why
    const { state } = machine.place
    const after = { ...before }
    for (const change of changes)
      if (change.op === "put") after[change.path] = fileEntry(change)
    const old = await state.notice()
    await state.saveNotice({
      isTold: false,
      updates: [
        ...(old && !old.isTold ? old.updates : []),
        { skill: name, before, after },
      ],
    })
    await runStep(machine, "pull")
    return null
  })
}

type Entries = Record<string, FileEntry>

const entriesOf = (name: string, files: Skill["files"]): Entries =>
  Object.fromEntries(
    [...files].map(([path, { entry }]) => [`skills/${name}/${path}`, entry])
  )

/**
 * The files of a skill by path in the bag, after a sync. `null` when a place
 * here has others than the bag.
 */
async function entriesHere(
  machine: Machine,
  name: string
): Promise<Entries | null> {
  const { files } = machine.place.ledger
  const { scans } = await scan(machine)
  const entries = new Map(
    Object.entries(files).map(([path, { entry }]) => [path, entry])
  )
  const copy = syncedCopy(scans, name, entries)
  return copy && entriesOf(name, copy)
}

function isSame(a: Entries, b: Entries): boolean {
  const paths = new Set([...Object.keys(a), ...Object.keys(b)])
  return [...paths].every((path) => sameEntry(a[path], b[path]))
}

/**
 * Takes back the updates that the notice names, in one version. A skill that
 * someone has changed after its update stays as it is.
 */
export async function undoUpdates(
  machine: Machine
): Promise<{ undone: string[]; left: string[] } | null> {
  const { state } = machine.place
  const notice = await state.notice()
  if (!notice) return null
  await runStep(machine, "sync")

  const now = new Map<string, Entries | null>()
  const undone = new Set<string>()
  const left = new Set<string>()
  const changes = new Map<string, Change>()
  for (const { skill, before, after } of notice.updates.toReversed()) {
    const current = now.has(skill)
      ? now.get(skill)
      : await entriesHere(machine, skill)
    now.set(skill, current ?? null)
    if (!current || !isSame(current, after)) {
      left.add(skill)
      continue
    }
    for (const path of Object.keys(after)) {
      const old = before[path]
      if (sameEntry(old, after[path])) continue
      changes.set(
        path,
        old ? { path, op: "put", ...old } : { path, op: "delete" }
      )
    }
    now.set(skill, before)
    undone.add(skill)
  }

  if (changes.size > 0) {
    const names = [...undone].sort().join(", ")
    const message = `Took back the update of ${names}`.slice(0, 500)
    const all = [...changes.values()]
    const why = await pushWhole(machine, all, new Map(), { message })
    if (why) throw new UserError(`The updates were not taken back: ${why}`)
    await runStep(machine, "pull")
  }
  await state.removeNotice()
  return { undone: [...undone].sort(), left: [...left].sort() }
}
