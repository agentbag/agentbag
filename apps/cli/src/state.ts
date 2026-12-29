import { randomUUID } from "node:crypto"
import * as fs from "node:fs/promises"
import { join, sep } from "node:path"
import {
  type Agent,
  DEFAULT_LIMITS,
  DEFAULT_ORIGIN,
  DEFAULT_PARTS_OFF,
  FIRST_PARTS,
  FileEntry,
  PushVersionRequest,
  parseBagPath,
  Sha256,
  SKILL_UPDATE_AGENTS,
  sameEntry,
  UpdateSkillUpdatesResponse,
} from "@agentbag/contract"
import { z } from "zod"
import { lookAt, readIfThere, sha256, writeInside } from "./disk.ts"
import { UserError } from "./io.ts"

const AgentName = z.enum(SKILL_UPDATE_AGENTS)

/**
 * Something for each agent. A newer version of the tool may have left agents
 * here that this one does not know: they stay, and do not damage the file.
 */
const byAgent = <T extends z.ZodType>(value: T) =>
  z
    .record(z.string(), value)
    .transform((all) => all as Partial<Record<Agent, z.output<T>>>)

const Config = z.object({
  origin: z.string().default(DEFAULT_ORIGIN),
  installationId: z.uuid(),
  bag: z
    .object({ id: z.string(), name: z.string(), slug: z.string() })
    .nullable()
    .default(null),
  /** What the user agreed to at setup. Nothing else is read for a push. */
  consent: z
    .object({
      agents: byAgent(z.string()),
      memory: z.boolean(),
    })
    .nullable()
    .default(null),
  /** Agents that the user switched off here. Nothing of them is read. */
  off: z.array(z.string()).default([]),
  /**
   * Parts of the bag that are off here. `null` until a server that knows them
   * has answered: until then only the consent to memory counts.
   */
  partsOff: z.array(z.string()).nullable().default(null),
  /**
   * The parts that the tool knew when it saved `partsOff`. A tool from before
   * plugins did not write that they are off, and nobody has said yes to them.
   */
  knownParts: z.array(z.string()).default([...FIRST_PARTS]),
  /** The user has said yes or no to memory, so setup does not ask again. */
  isMemoryAsked: z.boolean().default(false),
  /** The same for plugins. */
  isPluginsAsked: z.boolean().default(false),
  /**
   * The server's id of this machine when its choices were followed last. After
   * signing in again it may be another one, which knows nothing of them.
   */
  followed: z.string().nullable().default(null),
  /** The server went back, so it is still to be told what is chosen here. */
  keepsChoice: z.boolean().default(false),
  /** From the last answer of `/me`. */
  maxFileBytes: z.int().positive().default(DEFAULT_LIMITS.maxFileBytes),
  latestVersion: z.string().nullable().default(null),
})
export type Config = z.infer<typeof Config>

/** What the user agreed to, without the agents that are switched off. */
export function activeConsent({
  consent,
  off,
}: Pick<Config, "consent" | "off">): Config["consent"] {
  if (!consent) return null
  const agents = Object.fromEntries(
    Object.entries(consent.agents).filter(([agent]) => !off.includes(agent))
  )
  return { ...consent, agents }
}

/** The parts of the bag of which nothing is read or written here. */
export function partsOffIn({
  partsOff,
  consent,
  knownParts,
}: Pick<Config, "partsOff" | "consent" | "knownParts">): readonly string[] {
  const off: readonly string[] =
    partsOff ??
    DEFAULT_PARTS_OFF.filter((part) => part !== "memory" || !consent?.memory)
  const later = DEFAULT_PARTS_OFF.filter(
    (part) => !knownParts.includes(part) && !off.includes(part)
  )
  return [...off, ...later]
}

const Credential = z.object({
  /** The token is only ever sent to the server that gave it. */
  origin: z.string(),
  token: z.string().min(1),
  machineId: z.string(),
  bagId: z.string(),
  email: z.string(),
})
export type Credential = z.infer<typeof Credential>

/** In place of an item's hash: the bag may lack what is here. */
export const NOT_IN_BAG = "other-bag"
/** The bag has an older version, and what is here is an edit of that. */
export const EDITED_SINCE = "edited-since"

/** Stands for the bag of a server that this machine has left. */
export const LEFT_SERVER = "left-server"

const Item = z.object({
  /** What was on disk after the last pull: a file, or our part of one. */
  hash: z.string(),
  /** The bag's file that it stands for. */
  entry: FileEntry,
  /** We made it here, so uninstall takes it away again. */
  created: z.boolean(),
  /** Its name in the agent's settings. */
  key: z.string().optional(),
  /** What the agent's settings said in canonical form, without secrets. */
  read: z.string().optional(),
  /** What `hash` was before one of the marks below took its place. */
  before: z.string().optional(),
  /**
   * A plugin's bag file from before the server went back. What an agent's
   * settings hold does not say which other agents it is for.
   */
  text: z.string().optional(),
})
export type Item = z.infer<typeof Item>

const SourceRecord = z.object({
  identity: z.string().nullable(),
  items: z.record(z.string(), Item),
})
export type SourceRecord = z.infer<typeof SourceRecord>

const BagFile = z.object({
  entry: FileEntry,
  /** Kept for MCP servers, hooks and plugins, to compare meanings. */
  text: z.string().optional(),
})

const Ledger = z.object({
  bagId: z.string().nullable().default(null),
  /** The last version pulled completely, 0 for none. */
  seq: z.int().nonnegative().default(0),
  /** Its id. `null` when the server did not say it. */
  versionId: z.string().nullable().default(null),
  tag: z.string().nullable().default(null),
  packs: z.array(z.string()).default([]),
  /**
   * The parts that the tool knew at the last complete pull. Files of a later
   * part were passed over then, so an unchanged bag has to be read once more.
   */
  parts: z.array(z.string()).default([...FIRST_PARTS]),
  files: z.record(z.string(), BagFile).default({}),
  sources: z.record(z.string(), SourceRecord).default({}),
  /** Pushed since the last complete pull: what each place held then. */
  pushed: z
    .record(z.string(), z.record(z.string(), z.string().nullable()))
    .default({}),
  pushedSeq: z.int().nonnegative().default(0),
  pushedId: z.string().nullable().default(null),
  claimed: z.record(z.string(), FileEntry.nullable()).default({}),
  /** What a pull is writing now, in case it is interrupted. */
  applying: z.record(z.string(), FileEntry.nullable()).default({}),
  /**
   * The version that this is from. After the server went back also the one that
   * `files` are in, until the next complete pull.
   */
  seenSeq: z.int().nonnegative().default(0),
  seenId: z.string().nullable().default(null),
  /** Hashes of the instructions that move into the block. */
  adopt: byAgent(Sha256).default({}),
  /** The user's own instructions that a switched-off agent got back. */
  handedBack: byAgent(Sha256).default({}),
  /**
   * What was in a place when its agent or its part of the bag was switched on.
   * Setup did not show it, so it is not sent. A name that ends with "/" stands
   * for all below it, and an empty one for everything there.
   */
  local: z.record(z.string(), z.array(z.string())).default({}),
  /** Paths that the last pull left as they were. */
  behind: z.array(z.string()).default([]),
  /** Agents' files as they were before the first change; `null` for no file. */
  backups: z.record(z.string(), z.string().nullable()).default({}),
  /** Instructions that moved into our block, by the file they came from. */
  moved: z.record(z.string(), z.string()).default({}),
  /** The user's own files that we replaced or removed, by place and path. */
  replaced: z.record(z.string(), z.record(z.string(), z.string())).default({}),
  /** What an uninstall or a switching off still has to take back. */
  uninstalling: z.record(z.string(), SourceRecord).default({}),
  /** The Node that our session hooks start. */
  node: z.string().nullable().default(null),
  /** Files that hold our session hooks. */
  ownHooks: byAgent(z.string()).default({}),
  /** When something was last written for each agent. */
  writtenAt: byAgent(z.string()).default({}),
})
export type Ledger = z.infer<typeof Ledger>

const Pending = z.object({
  bagId: z.string(),
  body: PushVersionRequest,
  /** What each place held at the paths of the push. */
  states: z.record(z.string(), z.record(z.string(), z.string().nullable())),
})
export type Pending = z.infer<typeof Pending>

const Note = z.object({
  kind: z.enum(["held", "kept", "skipped", "stopped", "restored"]),
  what: z.string(),
  why: z.string(),
})
/**
 * Something the user should know. `held`: not sent. `kept`: not changed here,
 * because of a local edit. `skipped`: not taken part in. `stopped`: the push
 * as a whole. `restored`: the server went back to an older version of the bag.
 */
export type Note = z.infer<typeof Note>

const LastSync = z.object({
  at: z.string(),
  ok: z.boolean(),
  message: z.string(),
  notes: z.array(Note),
})
export type LastSync = z.infer<typeof LastSync>

/** What is known here about the updates of skills after a session. */
const SkillUpdateState = z.object({
  /** From the last answer of `/me`. */
  setting: UpdateSkillUpdatesResponse.nullable().default(null),
  isOnPlan: z.boolean().default(false),
  /** How often an agent was started on a day, in UTC. */
  starts: z
    .object({ day: z.string(), count: z.int().nonnegative() })
    .nullable()
    .default(null),
  last: z
    .object({ at: z.string(), message: z.string() })
    .nullable()
    .default(null),
})
export type SkillUpdateState = z.infer<typeof SkillUpdateState>

const SkillEntries = z.record(z.string(), FileEntry)

/** What the user is told about the updates by their agents, once. */
const Notice = z.object({
  isTold: z.boolean(),
  /** The oldest first, each with all files of the skill, by path in the bag. */
  updates: z.array(
    z.object({ skill: z.string(), before: SkillEntries, after: SkillEntries })
  ),
})
export type Notice = z.infer<typeof Notice>

/** A session that has ended, as its agent reported it. */
const Session = z.object({
  id: z.string(),
  agent: AgentName,
  cwd: z.string().nullable(),
  /** The full path of what the agent wrote down about it. */
  transcript: z.string(),
  at: z.string(),
})
export type Session = z.infer<typeof Session>

const SESSIONS = "sessions"
const SESSION_AGE_MS = 7 * 24 * 60 * 60 * 1000

/** Where the installer (`install.sh`, `install.ps1`) puts the program. */
const PROGRAM = "runtime"

/** What was said once in a session, by a hook of the bag. */
const SAID = "said"

const FILES = {
  config: "config.json",
  credential: "credential.json",
  ledger: "ledger.json",
  pending: "pending-push.json",
  lastSync: "last-sync.json",
  skillUpdates: "skill-updates.json",
  notice: "notice.json",
  wentBack: "went-back.json",
} as const

/** Everything the tool keeps on the machine, in `~/.agentbag`. */
export class State {
  readonly folder: string
  constructor(folder: string) {
    this.folder = folder
  }

  async exists(): Promise<boolean> {
    return (await readIfThere(join(this.folder, FILES.config))) !== null
  }

  async config(): Promise<Config> {
    return (
      (await this.#read(FILES.config, Config)) ??
      Config.parse({ installationId: randomUUID() })
    )
  }
  saveConfig = (config: Config) => this.#write(FILES.config, config)

  credential = () => this.#read(FILES.credential, Credential)
  saveCredential = (credential: Credential) =>
    this.#write(FILES.credential, credential)
  removeCredential = () => this.#remove(FILES.credential)

  async ledger(): Promise<Ledger> {
    return (await this.#read(FILES.ledger, Ledger)) ?? Ledger.parse({})
  }
  saveLedger = (ledger: Ledger) => this.#write(FILES.ledger, ledger)

  pending = () => this.#read(FILES.pending, Pending)
  savePending = (pending: Pending) => this.#write(FILES.pending, pending)
  removePending = () => this.#remove(FILES.pending)

  lastSync = () => this.#read(FILES.lastSync, LastSync)
  saveLastSync = (result: LastSync) => this.#write(FILES.lastSync, result)

  /** What the user was not told yet about a server that went back. */
  wentBack = () => this.#read(FILES.wentBack, Note)
  saveWentBack = (note: Note) => this.#write(FILES.wentBack, note)
  removeWentBack = () => this.#remove(FILES.wentBack)

  async skillUpdates(): Promise<SkillUpdateState> {
    const read = await this.#read(FILES.skillUpdates, SkillUpdateState)
    return read ?? SkillUpdateState.parse({})
  }
  /**
   * Only with the machine's lock, or what another command wrote in between
   * would be lost. Not after an uninstall, which may come while an agent works.
   */
  async saveSkillUpdates(
    changes: Partial<SkillUpdateState>,
    lock: Lock
  ): Promise<void> {
    await lock.check()
    if (!(await this.exists())) return
    const state = { ...(await this.skillUpdates()), ...changes }
    await this.#write(FILES.skillUpdates, state)
  }

  /** The updates since the user was last told, or the ones told last. */
  notice = () => this.#read(FILES.notice, Notice)
  saveNotice = (notice: Notice) => this.#write(FILES.notice, notice)
  removeNotice = () => this.#remove(FILES.notice)

  saveSession = (session: Session) =>
    this.#write(`${SESSIONS}/${session.id}.json`, session)
  removeSession = (id: string) => this.#remove(`${SESSIONS}/${id}.json`)
  removeSessions = () => this.#removeFolder(SESSIONS)

  /** The sessions still to be looked at, the oldest first. Old ones go. */
  async sessions(now: number): Promise<Session[]> {
    const folder = join(this.folder, SESSIONS)
    const names = await fs.readdir(folder).catch(() => [])
    const sessions: Session[] = []
    for (const name of names) {
      const session = await this.#read(`${SESSIONS}/${name}`, Session)
      if (session && now - Date.parse(session.at) < SESSION_AGE_MS)
        sessions.push(session)
      else {
        await this.#remove(`${SESSIONS}/${name}`)
        await this.#remove(`${SESSIONS}/${name}.damaged`)
      }
    }
    return sessions.sort((a, b) => a.at.localeCompare(b.at))
  }

  /** True the first time only, of any number of processes at once. */
  async isFirst(what: string, now: number): Promise<boolean> {
    const folder = join(this.folder, SAID)
    await fs.mkdir(folder, { recursive: true })
    for (const name of await fs.readdir(folder)) {
      const { mtimeMs } = await fs.stat(join(folder, name))
      if (now - mtimeMs > SESSION_AGE_MS) await this.#remove(`${SAID}/${name}`)
    }
    const name = sha256(what)
    try {
      await fs.writeFile(join(folder, name), "", { flag: "wx" })
      return true
    } catch {
      return false
    }
  }

  /** Where an agent works on a copy of a skill. */
  get runFolder(): string {
    return join(this.folder, "skill-run")
  }
  removeRunFolder = () => this.#removeFolder("skill-run")

  /** Takes away what a run made again after an uninstall. */
  async removeIfGone(): Promise<void> {
    // Only when it is empty.
    if (!(await this.exists())) await fs.rmdir(this.folder).catch(() => {})
  }

  /** All that belongs to the updates of skills. */
  async removeSkillUpdates(): Promise<void> {
    await this.removeSessions()
    await this.removeRunFolder()
    await this.#remove(FILES.skillUpdates)
    await this.removeNotice()
  }

  removeConfig = () => this.#remove(FILES.config)

  /** An uninstall that did not finish may have used it up. */
  hasBackup = async (name: string | undefined): Promise<boolean> =>
    name !== undefined &&
    (await lookAt(join(this.folder, ...name.split("/")))) !== null

  /** After its content is back in its place. */
  dropBackup = (name: string) =>
    fs.rm(join(this.folder, ...name.split("/")), { force: true })

  /**
   * Removes what is only ours, and says which files stay: the user's hook
   * scripts, and copies that could not be put back. The program itself stays
   * when the installer put it here: this process may run from it.
   */
  async removeAll(): Promise<string[]> {
    await this.removeSkillUpdates()
    for (const name of Object.values(FILES)) {
      await this.#remove(name)
      await this.#remove(`${name}.damaged`)
    }
    await this.#remove("lock")
    await this.#removeFolder(SAID)
    await fs.rm(join(this.folder, "bin"), { recursive: true, force: true })
    const left = await removeEmpty(this.folder)
    const program = join(this.folder, PROGRAM) + sep
    return left.filter((path) => !path.startsWith(program))
  }

  /**
   * A damaged file is put aside. Without a ledger the next push starts from
   * nothing, so the bag wins and what was here stays in its history.
   */
  async #read<T>(name: string, schema: z.ZodType<T>): Promise<T | null> {
    const path = join(this.folder, name)
    const bytes = await readIfThere(path)
    if (!bytes) return null
    try {
      return schema.parse(JSON.parse(bytes.toString("utf8")))
    } catch {
      await fs.rename(path, `${path}.damaged`)
      return null
    }
  }

  async #write(name: string, value: unknown): Promise<void> {
    await fs.mkdir(this.folder, { recursive: true, mode: 0o700 })
    const text = `${JSON.stringify(value, null, 2)}\n`
    await writeInside(this.folder, name, Buffer.from(text), { isPrivate: true })
  }

  async #remove(name: string): Promise<void> {
    await fs.rm(join(this.folder, name), { force: true })
  }

  /** An agent that still works in it can keep it on Windows. */
  async #removeFolder(name: string): Promise<void> {
    const options = { recursive: true, force: true, maxRetries: 5 }
    await fs.rm(join(this.folder, name), options).catch(() => {})
  }
}

/** Removes the folders that hold no file. Gives the files that are left. */
async function removeEmpty(folder: string): Promise<string[]> {
  const files: string[] = []
  for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name)
    files.push(...(entry.isDirectory() ? await removeEmpty(path) : [path]))
  }
  if (files.length === 0) await fs.rmdir(folder).catch(() => {})
  return files
}

const HEARTBEAT_MS = 5_000
/** A computer that slept wakes up with an old lock that is still in use. */
const STALE_MS = 5 * 60_000

const LockContent = z.object({ id: z.string(), pid: z.number() })

export type Lock = {
  /** Throws when another process has taken the lock over. */
  check(): Promise<void>
  release(): Promise<void>
}

/** Takes the lock of a folder, or gives `null` when a live process has it. */
export async function takeLock(folder: string): Promise<Lock | null> {
  await fs.mkdir(folder, { recursive: true, mode: 0o700 })
  const path = join(folder, "lock")
  const id = randomUUID()
  const content = JSON.stringify({ id, pid: process.pid })
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await fs.writeFile(path, content, { flag: "wx", mode: 0o600 })
      return hold(path, id)
    } catch (error) {
      if (!isTaken(error)) throw error
    }
    const old = await readLock(path)
    if (!old) continue
    if (!old.isStale) return null
    // Whoever renames the file takes it away. If that was not the file judged
    // above, another process was faster and gets its lock back.
    const aside = `${path}.${id}`
    try {
      await fs.rename(path, aside)
    } catch {
      continue
    }
    const moved = await fs.readFile(aside, "utf8")
    if (moved !== old.text) {
      await fs.link(aside, path).catch(() => {})
      await fs.rm(aside, { force: true })
      return null
    }
    await fs.rm(aside, { force: true })
  }
  return null
}

function isTaken(error: unknown): boolean {
  // Windows answers EPERM while the old file is being removed.
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "EEXIST" || error.code === "EPERM")
  )
}

async function readLock(
  path: string
): Promise<{ text: string; isStale: boolean } | null> {
  try {
    const { mtimeMs } = await fs.stat(path)
    const text = await fs.readFile(path, "utf8")
    const age = Date.now() - mtimeMs
    const content = LockContent.safeParse(parse(text))
    // Without content: another process is just writing it, or died doing so.
    if (!content.success) return { text, isStale: age > HEARTBEAT_MS }
    return { text, isStale: age > STALE_MS || !isAlive(content.data.pid) }
  } catch {
    return null
  }
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM"
  }
}

function hold(path: string, id: string): Lock {
  const isOurs = async () => {
    const text = await fs.readFile(path, "utf8").catch(() => "")
    return LockContent.safeParse(parse(text)).data?.id === id
  }
  const heartbeat = setInterval(() => {
    const now = new Date()
    isOurs()
      .then((ours) => (ours ? fs.utimes(path, now, now) : undefined))
      .catch(() => {})
  }, HEARTBEAT_MS)
  heartbeat.unref()
  return {
    async check() {
      if (!(await isOurs()))
        throw new UserError("Another sync took over. Run it again.")
    },
    async release() {
      clearInterval(heartbeat)
      if (await isOurs()) await fs.rm(path, { force: true })
    },
  }
}

/** Forgets which version of a bag this machine has. */
export function forgetVersion(ledger: Ledger): void {
  Object.assign(ledger, { seq: 0, versionId: null, tag: null })
  Object.assign(ledger, { pushedSeq: 0, pushedId: null })
  Object.assign(ledger, { seenSeq: 0, seenId: null })
}

/** Forgets what was sent, and what a pull was writing, since the last pull. */
export function forgetPushes(ledger: Ledger): void {
  Object.assign(ledger, { pushed: {}, pushedSeq: 0, pushedId: null })
  Object.assign(ledger, { claimed: {}, applying: {} })
  Object.assign(ledger, { seenSeq: 0, seenId: null })
}

/** The file is no longer known to be as the bag has it. */
function mark(item: Item, as: string): void {
  item.before ??= item.hash
  item.hash = as
}

/**
 * The bag has only what it had at the last complete pull. What was sent since,
 * or written by a pull that was cut off, is a change of this machine again.
 */
export function returnToPull(ledger: Ledger): void {
  forgetPushes(ledger)
  // The files here are not those of the last pull.
  ledger.tag = null
  for (const { items } of Object.values(ledger.sources))
    for (const [path, item] of Object.entries(items)) {
      const file = ledger.files[path]
      if (!file) mark(item, NOT_IN_BAG)
      else if (!sameEntry(file.entry, item.entry)) mark(item, EDITED_SINCE)
    }
}

/**
 * The files here stay, and are new to the bag that they are synced with next.
 * Only those that `isThere` finds in it, as they were at the last pull, are
 * known to be from it. What uninstall needs stays too.
 */
export function startAnew(
  ledger: Ledger,
  isThere: (path: string, entry: FileEntry) => boolean = () => false
): void {
  forgetVersion(ledger)
  forgetPushes(ledger)
  const { files } = ledger
  ledger.files = Object.fromEntries(
    Object.entries(files).filter(([path, { entry }]) => isThere(path, entry))
  )
  for (const { items } of Object.values(ledger.sources))
    for (const [path, item] of Object.entries(items))
      if (!Object.hasOwn(ledger.files, path)) {
        const text = files[path]?.text
        if (text !== undefined && parseBagPath(path)?.kind === "plugin")
          item.text = text
        mark(item, NOT_IN_BAG)
      }
}

export function recordOf(ledger: Ledger, source: string): SourceRecord {
  ledger.sources[source] ??= { identity: null, items: {} }
  return ledger.sources[source]
}
