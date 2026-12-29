import {
  type Change,
  type FileEntry,
  isIgnoredPath,
  localChanges,
  type Manifest,
  parseBagPath,
  sameEntry,
  scanForSecrets,
} from "@agentbag/contract"
import {
  baselineOf,
  isFromPull,
  isLocalOnly,
  isRecorded,
} from "./adapters/apply.ts"
import type { Adapter, Found, Scan, Source } from "./adapters/types.ts"
import { type Ledger, NOT_IN_BAG, type Note, type Pending } from "./state.ts"

export type Scans = Map<string, { source: Source; scan: Scan }>

/** Reads every place once, also one that two agents share. */
export async function scanAll(
  adapters: Adapter[],
  extra: Source[]
): Promise<Scans> {
  const scans: Scans = new Map()
  for (const source of extra)
    scans.set(source.id, { source, scan: await source.scan() })
  for (const adapter of adapters)
    for (const [source, scan] of (await adapter.capture()).sources)
      if (!scans.has(source.id)) scans.set(source.id, { source, scan })
  return scans
}

export type Group = {
  /**
   * Sent like the files of a new machine: when the bag has another version, it
   * keeps that one, and this one goes into the history.
   */
  isFromNothing: boolean
  changes: Change[]
  states: Pending["states"]
}

type Side = { from: Manifest; disk: Manifest; lost: Manifest }

export type LocalChanges = {
  /** What to push, in order. */
  groups: Group[]
  bytes: Map<string, Uint8Array>
  /** What is not sent. */
  held: Note[]
}

/** What the user changed on this machine since the last sync. */
export function findChanges(ledger: Ledger, scans: Scans): LocalChanges {
  const bytes = new Map<string, Uint8Array>()
  const held: Note[] = []
  const side = (): Side => ({ from: {}, disk: {}, lost: {} })
  const edited = side()
  const fresh = side()

  const paths = new Set<string>()
  for (const [id, { scan }] of scans) {
    for (const path of scan.found.keys()) paths.add(path)
    for (const path of Object.keys(ledger.sources[id]?.items ?? {}))
      paths.add(path)
    for (const path of Object.keys(ledger.pushed[id] ?? {})) paths.add(path)
  }

  for (const path of [...paths].sort()) {
    if (!parseBagPath(path) || isIgnoredPath(path)) continue
    const bag = bagEntry(ledger, path)
    const edits: Found[] = []
    // A place that never had what the bag has may hold an old copy, so what is
    // there is no edit of the bag's file.
    const strangers: Found[] = []
    let isDeleted = false
    let isUnclear = false
    for (const [id, { source, scan }] of scans) {
      if (!source.belongs(path)) continue
      if (scan.isUnclear(path)) {
        isUnclear = true
        continue
      }
      const current = scan.found.get(path)
      const baseline = baselineOf(ledger, id, path)
      if (isFromPull(ledger, path, current)) continue
      if (current) {
        if (current.hash === baseline) continue
        if (isLocalOnly(ledger, id, path)) {
          // The next pull puts the bag's version there, and says so.
          if (!bag)
            held.push({
              kind: "skipped",
              what: unitOf(ledger, id, path),
              why: UNSEEN,
            })
          continue
        }
        if (bag && sameEntry(current.entry, bag)) continue
        // Before the first pull that is so for every place.
        const isStranger =
          baseline === NOT_IN_BAG ||
          (baseline === undefined && (ledger.seq > 0 || bag !== undefined))
        ;(isStranger ? strangers : edits).push(current)
      } else if (typeof baseline === "string")
        // A folder that is gone, or made anew, says nothing about its files.
        isDeleted ||= isRecorded(ledger, source, scan)
    }

    if (edits.length === 0 && isDeleted && !isUnclear && bag)
      edited.from[path] = bag
    for (const [found, to] of [
      [strangers, fresh],
      [edits, edited],
    ] as const) {
      found.sort((a, b) => b.mtimeMs - a.mtimeMs)
      const [newest, ...others] = found
      if (!newest) continue
      const why = secretIn(newest)
      if (why) {
        held.push({ kind: "held", what: path, why })
        continue
      }
      if (bag && to === edited) to.from[path] = bag
      to.disk[path] = newest.entry
      bytes.set(newest.entry.sha256, newest.bytes)
      const other = others.find(({ entry }) => !sameEntry(entry, newest.entry))
      if (other && !secretIn(other)) {
        to.lost[path] = other.entry
        bytes.set(other.entry.sha256, other.bytes)
      }
    }
  }

  const group = (
    from: Manifest,
    to: Manifest,
    isFromNothing = false
  ): Group => {
    const changes = localChanges(from, to)
    const states = statesOf(ledger, scans, changes)
    return { changes, states, isFromNothing }
  }
  const main = group(edited.from, edited.disk)
  const others = group({}, edited.lost)
  const groups = [
    // Of these it is the first one that wins, as on a machine that never pulled.
    group({}, fresh.disk, true),
    group({}, fresh.lost, true),
    // Of edits the last one wins: the older one goes first, into the history.
    ...(ledger.seq === 0
      ? [main, { ...others, isFromNothing: true }]
      : [others, main]),
  ]
  return {
    groups: groups.filter(({ changes }) => changes.length > 0),
    bytes,
    held,
  }
}

const UNSEEN =
  "was here before it was switched on, so it stays on this machine. To sync it, run agentbag setup"

/** What the user knows it as: a skill that is only here is one thing. */
function unitOf({ local }: Ledger, id: string, path: string): string {
  const names = local[id] ?? []
  const whole = names.find((name) => name !== "" && path.startsWith(name))
  return whole?.endsWith("/") ? whole.slice(0, -1) : path
}

function bagEntry(ledger: Ledger, path: string): FileEntry | undefined {
  return Object.hasOwn(ledger.claimed, path)
    ? (ledger.claimed[path] ?? undefined)
    : ledger.files[path]?.entry
}

function secretIn({ bytes, path }: Found): string | null {
  const [finding] = scanForSecrets(bytes, path)
  return finding
    ? `looks like it holds a secret (${finding.rule}, line ${finding.line})`
    : null
}

/**
 * What each place holds at the paths of a push. A place with other content
 * than the one sent is left out: that content is still to be dealt with.
 */
function statesOf(
  ledger: Ledger,
  scans: Scans,
  changes: Change[]
): Pending["states"] {
  const states: Pending["states"] = {}
  for (const [id, { source, scan }] of scans) {
    const state: Record<string, string | null> = {}
    for (const change of changes) {
      const { path } = change
      if (!source.belongs(path) || scan.isUnclear(path)) continue
      const current = scan.found.get(path)
      if (
        !current ||
        current.hash === baselineOf(ledger, id, path) ||
        (change.op === "put" && sameEntry(change, current.entry))
      )
        state[path] = current?.hash ?? null
    }
    states[id] = state
  }
  return states
}
