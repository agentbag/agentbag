import { randomUUID } from "node:crypto"
import {
  BAG_PARTS,
  BLOB_FETCH_BATCH,
  BLOB_MISSING_BATCH,
  type Change,
  type FileEntry,
  fileEntry,
  findPathCollisions,
  isIgnoredPath,
  isSafePath,
  isUnknownEntry,
  MAX_PUSH_CHANGES,
  MissingBlobsDetails,
  PathCollisionDetails,
  parseBagPath,
  SecretDetectedDetails,
  sameEntry,
} from "@agentbag/contract"
import { applyTo, isFromPull, isRecorded } from "./adapters/apply.ts"
import { activeAdapters, commonSources } from "./adapters/index.ts"
import type {
  Adapter,
  Applied,
  Place,
  ResolvedFiles,
  Source,
} from "./adapters/types.ts"
import { findChanges, type Group, type Scans, scanAll } from "./changes.ts"
import { ApiFailure, type Base, type Client } from "./client.ts"
import { sha256 } from "./disk.ts"
import { clean, UserError } from "./io.ts"
import {
  activeConsent,
  type Config,
  forgetPushes,
  type Ledger,
  type Lock,
  type Note,
  type Pending,
  returnToPull,
  startAnew,
} from "./state.ts"

export type Machine = {
  place: Place
  config: Config
  client: Client
  lock: Lock
}

export type SyncResult = {
  sent: number
  written: number
  removed: number
  notes: Note[]
}

/** Push, then pull. A machine whose push is refused still receives. */
export async function sync(machine: Machine): Promise<SyncResult> {
  const pushed = await push(machine)
  const pulled = await pull(machine)
  return {
    ...pulled,
    sent: pushed.sent + pulled.sent,
    notes: [...pushed.notes, ...pulled.notes],
  }
}

function bagIdOf({ bag }: Config): string {
  if (!bag) throw new UserError("This machine has no bag. Run setup first.")
  return bag.id
}

export async function scan({
  place,
  config,
}: Pick<Machine, "place" | "config">): Promise<{
  adapters: Adapter[]
  scans: Scans
}> {
  const adapters = await activeAdapters(place, activeConsent(config))
  return { adapters, scans: await scanAll(adapters, commonSources(place)) }
}

// The version that this machine has

/**
 * The bag has no such version any more: the server was put back to a backup.
 * Compared with the bag as it is now, what came later would look like deletes.
 */
class LostBase extends UserError {
  constructor() {
    super("The server is not up to date yet. Try again soon.")
  }
}

const pulledBase = ({ seq, versionId }: Ledger): Base => ({
  seq,
  id: versionId,
})

const pushedBase = ({ pushedSeq, pushedId }: Ledger): Base => ({
  seq: pushedSeq,
  id: pushedId,
})

/** What a pull that was cut off had begun to write, or a recovery looked at. */
const seenBase = ({ seenSeq, seenId }: Ledger): Base => ({
  seq: seenSeq,
  id: seenId,
})

/** The newest version that something here is from. */
const newestBase = (ledger: Ledger): Base =>
  [seenBase(ledger), pulledBase(ledger)].reduce(
    (newest, each) => (each.seq > newest.seq ? each : newest),
    pushedBase(ledger)
  )

type Answer = { seq: number | null; isBaseKnown?: boolean | undefined }

/** A server from before the ids does not say it, but its number may. */
const isLost = (base: Base, { seq, isBaseKnown }: Answer): boolean =>
  isBaseKnown === false || (seq !== null && seq < base.seq)

/** Whether the server went back to before the version that this machine has. */
export async function isBaseLost({
  place,
  config,
  client,
}: Machine): Promise<boolean> {
  const { ledger } = place
  const base = newestBase(ledger)
  if (base.seq === 0) return false
  const head = await client.head(bagIdOf(config), null, base)
  if (isLost(base, head)) return true
  // A server that does not give ids refuses them too.
  if (!head.versionId)
    Object.assign(ledger, { versionId: null, pushedId: null, seenId: null })
  return false
}

/** Before something is sent on top of the version that this machine has. */
async function checkBase(machine: Machine): Promise<void> {
  if (await isBaseLost(machine)) throw new LostBase()
}

const wentBack = (why: string): Note => ({
  kind: "restored",
  what: "Your bag",
  why: `the server went back to an older version of it. Nothing was removed here, ${why}`,
})

const SENDS_AGAIN = wentBack(
  "and what the bag lacks is sent again. Where a file differs, the bag's version may take its place here, and this machine's is in the bag's history"
)

const ONLY_RECEIVES = wentBack(
  "but this machine sends nothing, since it only receives on the current plan. What the bag lacks stays here. Where the bag has another version of a file, that one takes its place, and a copy of the one here is in ~/.agentbag/backup"
)

/**
 * After `LostBase`: what this machine has and the bag lacks is new to it, as on
 * a machine that joins. When only what came since the last complete pull is
 * gone, it is a change again.
 */
async function startOver(machine: Machine): Promise<void> {
  const { place, client, config, lock } = machine
  const { ledger, state } = place
  const base = pulledBase(ledger)
  const { files, ...head } = await client.resolved(bagIdOf(config), base)
  await lock.check()
  // It was made on the version that is gone.
  await state.removePending()
  // Before the ledger, which then no longer shows that the server went back.
  await state.saveWentBack(client.isReadOnly ? ONLY_RECEIVES : SENDS_AGAIN)
  config.keepsChoice = true
  await state.saveConfig(config)
  if (base.seq === 0 || isLost(base, head)) {
    startAnew(ledger, (path, entry) => {
      const file = Object.hasOwn(files, path) ? files[path] : undefined
      if (!file) return false
      return isUnknownEntry(file) || sameEntry(fileEntry(file), entry)
    })
    const { seq, versionId = null } = head
    Object.assign(ledger, { seenSeq: seq, seenId: versionId })
  } else returnToPull(ledger)
  await state.saveLedger(ledger)
}

// Push

/** The server takes nothing more now. What was edited here stays as it is. */
class Stopped extends Error {}

const HOLDS_SECRET = "looks like it holds a secret"
const NO_STORAGE = "the account has no storage left"

const STOP_REASONS: Record<string, string> = {
  storage_full: "The account has no storage left.",
  forbidden_plan: "This plan does not allow changes from this machine.",
}

type Pushed = { sent: number; notes: Note[] }

/** `off` has the agents and the parts of the bag of which nothing is read. */
export async function push(
  machine: Machine,
  off = { agents: machine.config.off, parts: machine.place.partsOff }
): Promise<Pushed> {
  try {
    return await pushChanges(machine, off)
  } catch (error) {
    if (!(error instanceof LostBase)) throw error
    await startOver(machine)
    return pushChanges(machine, off)
  }
}

async function pushChanges(
  machine: Machine,
  off: { agents: string[]; parts: readonly string[] }
): Promise<Pushed> {
  const { place, config, client } = machine
  const look = () =>
    scan({
      place: { ...place, partsOff: off.parts },
      config: { ...config, off: off.agents },
    })
  const { state, ledger } = place
  const bagId = bagIdOf(config)
  const notes: Note[] = []
  let sent = 0
  try {
    const pending = await state.pending()
    if (pending) {
      const { scans } = await look()
      // Not when something in it was switched off since. What else is in it is
      // found again below.
      const isStillOn = Object.keys(pending.states).every((id) => scans.has(id))
      if (pending.bagId !== bagId || !isStillOn) await state.removePending()
      else {
        await checkBase(machine)
        sent += await post(machine, pending, findBytes(scans), notes)
      }
    }

    const { scans } = await look()
    for (const { scan: each } of scans.values()) notes.push(...each.notes)
    const { groups, bytes, held } = findChanges(ledger, scans)
    notes.push(...held)
    if (groups.length === 0) return { sent, notes }

    await checkBase(machine)
    const me = await client.me()
    if (me.limits.maxFileBytes)
      config.maxFileBytes = place.maxFileBytes = me.limits.maxFileBytes
    if (me.machine.readOnly)
      throw new Stopped(
        "This machine only receives on the current plan. Its edits stay here."
      )
    for (const group of groups)
      sent += await sendGroup(machine, group, bytes, notes)
  } catch (error) {
    const why =
      error instanceof Stopped
        ? error.message
        : whyPaused(error, place.io.now())
    if (why === null) throw error
    notes.push({ kind: "stopped", what: "Sending", why })
  }
  return { sent, notes }
}

/**
 * The server takes no more changes for a while, and what was being sent waits
 * for the next run. `null` for any other error.
 */
function whyPaused(error: unknown, now: number): string | null {
  if (!(error instanceof ApiFailure) || error.code !== "rate_limited")
    return null
  const reason = "Paused after too many changes"
  if (error.retryAfter === null) return `${reason}. Try again later`
  // Rounded up, so that a sync at that minute goes through.
  const end = new Date(now + error.retryAfter * 1000 + 59_999).toISOString()
  const until = end.slice(0, 16).replace("T", " ")
  return `${reason}, until ${until} UTC`
}

function findBytes(scans: Scans): Map<string, Uint8Array> {
  const bytes = new Map<string, Uint8Array>()
  for (const { scan: each } of scans.values())
    for (const found of each.found.values())
      bytes.set(found.entry.sha256, found.bytes)
  return bytes
}

async function sendGroup(
  machine: Machine,
  group: Group,
  bytes: Map<string, Uint8Array>,
  notes: Note[]
): Promise<number> {
  const bagId = bagIdOf(machine.config)
  const refused = await upload(machine, hashesOf(group.changes), bytes)
  const changes = group.changes.filter((change) => {
    const why = change.op === "put" ? refused.get(change.sha256) : undefined
    if (why) notes.push({ kind: "held", what: change.path, why })
    return !why
  })
  const { ledger } = machine.place
  // What was pushed since the last pull is edited from that push on. Against
  // the older base, taking an edit back would look like no change.
  const isRepeat = ({ path }: Change) => Object.hasOwn(ledger.claimed, path)
  // After the server went back, until the next pull: these are in the bag as
  // they were here, and the bag's version wins over all others.
  const isSeen = ({ path }: Change) =>
    ledger.seq === 0 &&
    ledger.bagId === bagId &&
    Object.hasOwn(ledger.files, path)
  const repeats = changes.filter(isRepeat)
  const others = changes.filter((change) => !isRepeat(change))
  const parts: [Base, Change[]][] = group.isFromNothing
    ? [[{ seq: 0, id: null }, changes]]
    : [
        [pushedBase(ledger), repeats],
        [seenBase(ledger), others.filter(isSeen)],
        [pulledBase(ledger), others.filter((change) => !isSeen(change))],
      ]
  let sent = 0
  for (const [base, some] of parts)
    for (let i = 0; i < some.length; i += MAX_PUSH_CHANGES) {
      const part = some.slice(i, i + MAX_PUSH_CHANGES)
      const body = { ...onBase(base), changes: part }
      const pending = { bagId, states: group.states, body }
      sent += await post(machine, pending, bytes, notes)
    }
  return sent
}

/** How a new push begins, that was made on this version. */
const onBase = ({ seq, id }: Base) => ({
  changeId: randomUUID(),
  baseSeq: seq,
  ...(id === null ? {} : { baseId: id }),
})

function hashesOf(changes: Change[]): string[] {
  const hashes = changes.flatMap((change) =>
    change.op === "put" ? [change.sha256] : []
  )
  return [...new Set(hashes)]
}

/** Uploads what the server lacks. Gives the reason for each refused file. */
async function upload(
  { client, config }: Machine,
  hashes: string[],
  bytes: Map<string, Uint8Array>
): Promise<Map<string, string>> {
  const bagId = bagIdOf(config)
  const refused = new Map<string, string>()
  for (let i = 0; i < hashes.length; i += BLOB_MISSING_BATCH) {
    const { missing } = await client.missingBlobs(
      bagId,
      hashes.slice(i, i + BLOB_MISSING_BATCH)
    )
    const queue = [...missing]
    const worker = async () => {
      for (let hash = queue.shift(); hash; hash = queue.shift()) {
        const content = bytes.get(hash)
        if (!content) {
          refused.set(hash, "was changed while it was sent")
          continue
        }
        try {
          await client.putBlob(bagId, hash, content)
        } catch (error) {
          if (!(error instanceof ApiFailure)) throw error
          if (error.code === "secret_detected") refused.set(hash, HOLDS_SECRET)
          else if (error.code === "too_large") refused.set(hash, "is too large")
          // A delete in the same push needs no room, so it still goes.
          else if (error.code === "storage_full") refused.set(hash, NO_STORAGE)
          else throw stopOr(error)
        }
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()])
  }
  return refused
}

/**
 * Sends changes as one version with a message, as a whole or not at all. The
 * next pull brings them here like any other. `null` when it was stored, or the
 * reason why not.
 */
export async function pushWhole(
  machine: Machine,
  changes: Change[],
  bytes: Map<string, Uint8Array>,
  about: { message: string; kind?: "agent" }
): Promise<string | null> {
  const bagId = bagIdOf(machine.config)
  const refused = await upload(machine, hashesOf(changes), bytes)
  const [why] = refused.values()
  if (why) return why
  const base = pulledBase(machine.place.ledger)
  const body = { ...onBase(base), changes, ...about }
  const notes: Note[] = []
  await post(machine, { bagId, states: {}, body }, bytes, notes)
  return notes[0]?.why ?? null
}

function stopOr(error: ApiFailure): Error {
  const reason = STOP_REASONS[error.code]
  if (reason) return new Stopped(reason)
  // The same request would be refused again, unlike one that never arrived.
  const isRefusal = error.status >= 400 && error.status < 500
  return isRefusal &&
    error.code !== "unauthorized" &&
    error.code !== "rate_limited"
    ? new Stopped(`The server refused: ${clean(error.message)}`)
    : error
}

/**
 * Sends one push. It is on disk before it leaves, so that after a crash the
 * same change id is sent again and the server makes one version at most.
 */
async function post(
  machine: Machine,
  pending: Pending,
  bytes: Map<string, Uint8Array>,
  notes: Note[]
): Promise<number> {
  const { place, client } = machine
  const { state, ledger } = place
  const { bagId, body, states } = pending
  // Only what `pushWhole` sends has a message. When that is refused, it must
  // not hold up what the user changed.
  const isWhole = body.message !== undefined
  const drop = async (why: string) => {
    await state.removePending()
    notes.push({ kind: "held", what: body.message ?? "An update", why })
    return 0
  }
  await machine.lock.check()
  await state.savePending(pending)
  for (let attempt = 1; ; attempt++) {
    try {
      const answer = await client.push(bagId, body)
      const { seq, versionId = null } = answer
      const lost = answer.conflicts.flatMap(({ path, winner }) =>
        winner === "head" ? [path] : []
      )
      for (const change of body.changes) {
        const { path } = change
        // The bag kept its own version, so the next edit is not made on ours.
        if (!lost.includes(path))
          ledger.claimed[path] = change.op === "put" ? fileEntry(change) : null
        for (const [source, state] of Object.entries(states)) {
          const held = state[path]
          if (held === undefined) continue
          ledger.pushed[source] ??= {}
          ledger.pushed[source][path] = held
        }
      }
      if (seq >= ledger.pushedSeq)
        Object.assign(ledger, { pushedSeq: seq, pushedId: versionId })
      await state.saveLedger(ledger)
      await state.removePending()
      return body.changes.length
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error
      if (error.code === "missing_blobs" && attempt < 3) {
        const details = MissingBlobsDetails.safeParse(error.details)
        const missing = details.data?.missing ?? hashesOf(body.changes)
        const refused = await upload(machine, missing, bytes)
        if (refused.size === 0) continue
        if (isWhole) return drop("a part of it was not stored")
        await state.removePending()
        const rest = body.changes.filter(
          (change) => change.op !== "put" || !refused.has(change.sha256)
        )
        // What is no longer on disk is looked at again in the next scan.
        return postAgain(machine, pending, rest, bytes, notes)
      }
      if (isWhole && error.status < 500) return drop(clean(error.message))
      if (error.code === "unknown_base") throw new LostBase()
      const refusal = refusalOf(error, body.changes, ledger)
      if (refusal) {
        await state.removePending()
        const { paths, why } = refusal
        for (const path of paths) notes.push({ kind: "held", what: path, why })
        const rest = body.changes.filter(({ path }) => !paths.includes(path))
        return postAgain(machine, pending, rest, bytes, notes)
      }
      const reason = stopOr(error)
      if (reason instanceof Stopped) await state.removePending()
      throw reason
    }
  }
}

/**
 * What a full account cannot take: files that the bag did not hold at the last
 * pull. When there are none of those, every file that is not a delete.
 */
function needRoom(changes: Change[], { files }: Ledger): string[] {
  const held = new Set(Object.values(files).map(({ entry }) => entry.sha256))
  const puts = changes.filter((change) => change.op === "put")
  const added = puts.filter(({ sha256 }) => !held.has(sha256))
  return (added.length > 0 ? added : puts).map(({ path }) => path)
}

/** The changes that a push was refused for. `null` when it was all of it. */
function refusalOf(
  { code, details }: ApiFailure,
  changes: Change[],
  ledger: Ledger
): { paths: string[]; why: string } | null {
  const refuse = (named: string[], why: string) => {
    const paths = changes
      .map(({ path }) => path)
      .filter((path) => named.includes(path))
    return paths.length > 0 ? { paths, why } : null
  }
  if (code === "path_collision") {
    const { data } = PathCollisionDetails.safeParse(details)
    const named = data?.collisions.flatMap(({ paths }) => paths) ?? []
    return refuse(named, "another file has the same name on some systems")
  }
  if (code === "secret_detected") {
    const { data } = SecretDetectedDetails.safeParse(details)
    return refuse(data?.paths ?? [], HOLDS_SECRET)
  }
  if (code === "storage_full")
    return refuse(needRoom(changes, ledger), NO_STORAGE)
  return null
}

async function postAgain(
  machine: Machine,
  pending: Pending,
  changes: Change[],
  bytes: Map<string, Uint8Array>,
  notes: Note[]
): Promise<number> {
  if (changes.length === 0) return 0
  const body = { ...pending.body, changeId: randomUUID(), changes }
  return post(machine, { ...pending, body }, bytes, notes)
}

// Pull

/** It sends too when the server went back: what the bag lacks is only here. */
export async function pull(machine: Machine): Promise<SyncResult> {
  try {
    return { ...(await pullChanges(machine)), sent: 0 }
  } catch (error) {
    if (!(error instanceof LostBase)) throw error
    await startOver(machine)
    const { sent, notes } = await push(machine)
    const pulled = await pullChanges(machine)
    return { ...pulled, sent, notes: [...notes, ...pulled.notes] }
  }
}

async function pullChanges(
  machine: Machine
): Promise<Omit<SyncResult, "sent">> {
  const { place, client, config, lock } = machine
  const { ledger, state } = place
  const bagId = bagIdOf(config)
  const { adapters, scans } = await scan(machine)

  const isComplete =
    ledger.bagId === bagId &&
    ledger.behind.length === 0 &&
    Object.keys(ledger.pushed).length === 0 &&
    Object.keys(ledger.applying).length === 0 &&
    BAG_PARTS.every((part) => ledger.parts.includes(part)) &&
    [...scans.values()].every(({ source, scan: each }) => {
      const record = ledger.sources[source.id]
      if (!record) return false
      const isEmpty = Object.keys(record.items).length === 0
      return each.isThere
        ? isRecorded(ledger, source, each)
        : isEmpty || each.notes.length > 0
    })
  const newest = newestBase(ledger)
  const head = await client.head(bagId, isComplete ? ledger.tag : null, newest)
  if (isComplete && head.resolvedTag === ledger.tag) {
    // Other versions with the same files, mostly newer ones. The next edit is
    // made on the last of them: the server may delete the older ones.
    const { seq, versionId = null } = head
    if (
      seq !== null &&
      (seq !== ledger.seq || versionId !== ledger.versionId)
    ) {
      forgetPushes(ledger)
      Object.assign(ledger, { seq, versionId })
      await lock.check()
      await state.saveLedger(ledger)
    }
    return { written: 0, removed: 0, notes: [] }
  }

  // What the bag lacks would look like deletes, also when an answer is from
  // before our own push. The last pull counts too: the server may have gone back
  // just before that push.
  if (isLost(newest, head)) throw new LostBase()
  // And the one that a pull was writing when it was cut off, before that push.
  const seen = seenBase(ledger)
  if (seen.id !== newest.id && seen.seq > 0) {
    const answer = await client.head(bagId, null, seen)
    if (isLost(seen, answer)) throw new LostBase()
  }
  const pulled = pulledBase(ledger)
  const resolved = await client.resolved(bagId, pulled)
  if (isLost(pulled, resolved) || resolved.seq < newest.seq)
    throw new LostBase()

  const notes: Note[] = []
  const entries = new Map<string, FileEntry>()
  const unknown = new Set<string>()
  const skip = (path: string, why: string) => {
    unknown.add(path)
    notes.push({ kind: "skipped", what: clean(path), why })
  }
  for (const [path, entry] of Object.entries(resolved.files)) {
    if (!isSafePath(path)) skip(path, "is not a safe path, so it was refused")
    else if (isUnknownEntry(entry) || !parseBagPath(path)) unknown.add(path)
    else if (!isIgnoredPath(path)) entries.set(path, fileEntry(entry))
  }
  for (const { paths } of findPathCollisions([...entries.keys()]))
    for (const path of paths) {
      entries.delete(path)
      skip(path, "another file has the same name on some systems")
    }

  const bytes = new Map<string, Uint8Array>()
  for (const [hash, content] of findBytes(scans))
    if (sha256(content) === hash) bytes.set(hash, content)
  for (const { text } of Object.values(ledger.files))
    if (text !== undefined) bytes.set(sha256(text), Buffer.from(text))
  await download(machine, needed(entries, scans, bytes), bytes)

  const files: ResolvedFiles = {
    entries,
    unknown,
    packs: resolved.packs.map(({ slug }) => slug),
    isReadOnly: client.isReadOnly,
    bytesOf: (entry) => bytes.get(entry.sha256),
  }
  await lock.check()
  // What a pull that was cut off had written is ours to replace.
  for (const [id, { source, scan: each }] of scans)
    for (const path of Object.keys(ledger.applying)) {
      const current = each.found.get(path)
      if (!source.belongs(path) || !isFromPull(ledger, path, current)) continue
      ledger.pushed[id] ??= {}
      ledger.pushed[id][path] = current?.hash ?? null
    }
  ledger.applying = Object.fromEntries(entries)
  for (const path of Object.keys(ledger.files))
    if (!entries.has(path) && !unknown.has(path)) ledger.applying[path] = null
  const { seq, versionId = null } = resolved
  Object.assign(ledger, { seenSeq: seq, seenId: versionId })
  await state.saveLedger(ledger)

  const applied: Applied = { written: [], removed: [], behind: [], notes }
  for (const source of commonSources(place))
    await applyTo(source, files, ledger, applied)
  const changed = new Map<Adapter, string[]>()
  for (const adapter of adapters) {
    await lock.check()
    const result = await adapter.apply(files, ledger)
    changed.set(adapter, [...result.written, ...result.removed])
    for (const key of ["written", "removed", "behind"] as const)
      applied[key].push(...result[key])
    notes.push(...result.notes)
    await state.saveLedger(ledger)
  }
  const at = new Date(place.io.now()).toISOString()
  for (const agent of await writtenFor(changed)) ledger.writtenAt[agent] = at

  const old = ledger.files
  ledger.files = {}
  for (const [path, entry] of entries) {
    const content = isStructured(path) ? bytes.get(entry.sha256) : undefined
    ledger.files[path] = content
      ? { entry, text: Buffer.from(content).toString("utf8") }
      : { entry }
  }
  for (const path of unknown) if (old[path]) ledger.files[path] = old[path]
  Object.assign(ledger, {
    bagId,
    seq,
    versionId,
    seenSeq: 0,
    seenId: null,
    tag: resolved.resolvedTag,
    packs: files.packs,
    parts: [...BAG_PARTS],
    pushed: {},
    pushedSeq: 0,
    pushedId: null,
    claimed: {},
    applying: {},
    adopt: {},
    behind: [...new Set(applied.behind)],
  })
  await lock.check()
  await state.saveLedger(ledger)
  return {
    written: new Set(applied.written).size,
    removed: new Set(applied.removed).size,
    notes: unique(notes),
  }
}

/** The agents that got something new, also through a folder that they share. */
async function writtenFor(changed: Map<Adapter, string[]>) {
  const places = new Map<Adapter, Map<string, Source>>()
  for (const adapter of changed.keys()) {
    const sources = await adapter.sources()
    places.set(adapter, new Map(sources.map((each) => [each.id, each])))
  }
  return [...places].flatMap(([adapter, own]) => {
    const isWritten = [...changed].some(
      ([other, paths]) =>
        (other === adapter && paths.length > 0) ||
        [...own.values()].some(
          (source) =>
            places.get(other)?.has(source.id) &&
            paths.some((path) => source.belongs(path))
        )
    )
    return isWritten ? [adapter.agent] : []
  })
}

/** Files whose meaning is compared and not only the bytes. */
function isStructured(path: string): boolean {
  const kind = parseBagPath(path)?.kind
  return kind === "mcp" || kind === "hook" || kind === "plugin"
}

/**
 * The contents that some place on this machine does not have yet, and those of
 * all MCP servers, hooks and plugins. They are known by what is in them, also
 * when their part of the bag is off here and is switched on later.
 */
function needed(
  entries: Map<string, FileEntry>,
  scans: Scans,
  bytes: Map<string, Uint8Array>
): string[] {
  const hashes = new Set<string>()
  for (const [path, entry] of entries) {
    if (bytes.has(entry.sha256)) continue
    const isMissing = [...scans.values()].some(({ source, scan: each }) => {
      if (!source.belongs(path)) return false
      const found = each.found.get(path)
      return !found || !sameEntry(found.entry, entry)
    })
    if (isMissing || isStructured(path)) hashes.add(entry.sha256)
  }
  return [...hashes]
}

async function download(
  { client, config }: Machine,
  hashes: string[],
  bytes: Map<string, Uint8Array>
): Promise<void> {
  const bagId = bagIdOf(config)
  let queue = hashes
  while (queue.length > 0) {
    const batch = queue.slice(0, BLOB_FETCH_BATCH)
    const { blobs, rest } = await client.fetchBlobs(bagId, batch)
    for (const { sha256: hash, data } of blobs) {
      const content = Buffer.from(data, "base64")
      if (sha256(content) !== hash)
        throw new UserError("A file arrived damaged. Try again.")
      bytes.set(hash, content)
    }
    // The server must make progress, or this would never end.
    const missing = batch.filter((hash) => !bytes.has(hash))
    const isStuck =
      missing.length === batch.length ||
      missing.some((hash) => !rest.includes(hash))
    if (isStuck) throw new UserError("The server lacks a file. Try again.")
    queue = [...missing, ...queue.slice(batch.length)]
  }
}

export function unique(notes: Note[]): Note[] {
  const seen = new Map(
    notes.map((note) => [`${note.kind} ${note.what} ${note.why}`, note])
  )
  return [...seen.values()]
}
