import { type FileEntry, sameEntry } from "@agentbag/contract"
import { clean } from "../io.ts"
import { type Item, type Ledger, recordOf } from "../state.ts"
import type {
  Applied,
  Found,
  Operation,
  ResolvedFiles,
  Scan,
  Source,
} from "./types.ts"

/**
 * What a place should hold at a path when nobody touched it since the last
 * sync: the hash of its content, `null` for nothing, `undefined` when we never
 * had to do with it.
 */
export function baselineOf(
  ledger: Ledger,
  source: string,
  path: string
): string | null | undefined {
  const pushed = ledger.pushed[source]?.[path]
  return pushed !== undefined
    ? pushed
    : ledger.sources[source]?.items[path]?.hash
}

/**
 * Whether a file was here when its agent or its part of the bag was switched on,
 * and setup has not shown it since. What the bag has brought is not meant.
 */
export function isLocalOnly(
  ledger: Ledger,
  source: string,
  path: string
): boolean {
  if (baselineOf(ledger, source, path) !== undefined) return false
  const names = ledger.local[source] ?? ledger.local[unnamedMemory(source)]
  return (names ?? []).some(
    (name) =>
      name === path ||
      ((name === "" || name.endsWith("/")) && path.startsWith(name))
  )
}

/**
 * How the ledger calls a memory folder whose repository had no remote address,
 * and so no name in the bag, when memory was switched on.
 */
export function unnamedMemory(source: string): string {
  return source.replace(/^memory:[^:]*:/, "memory::")
}

/** The folder is there and is the one that the ledger speaks of. */
export function isRecorded(ledger: Ledger, source: Source, scan: Scan) {
  const record = ledger.sources[source.id]
  return scan.isThere && record?.identity === scan.identity
}

/** Whether a pull that was interrupted had already brought this content. */
export function isFromPull(
  ledger: Ledger,
  path: string,
  current: Found | undefined
): boolean {
  if (!Object.hasOwn(ledger.applying, path)) return false
  const target: FileEntry | null = ledger.applying[path] ?? null
  return target === null || !current
    ? target === null && !current
    : sameEntry(target, current.entry)
}

/**
 * Makes one place hold what the bag has. A path whose content is not what we
 * know from the last sync is neither overwritten nor removed.
 */
export async function applyTo(
  source: Source,
  files: ResolvedFiles,
  ledger: Ledger,
  applied: Applied
): Promise<void> {
  const scan = await source.scan()
  const record = recordOf(ledger, source.id)
  const recorded = isRecorded(ledger, source, scan)
  const operations: Operation[] = []
  /** What the bag's files take the place of, and what is said about it. */
  const replaced = new Map<string, string>()
  const keep = (path: string, why: string) => {
    applied.behind.push(path)
    applied.notes.push({ kind: "kept", what: path, why })
  }

  const paths = new Set(
    [...files.entries.keys()].filter((path) => source.belongs(path))
  )
  for (const path of Object.keys(record.items)) paths.add(path)
  for (const path of Object.keys(ledger.pushed[source.id] ?? {}))
    paths.add(path)

  // The user's own entry next to the bag's, for an agent that the bag's is not
  // for. Without the bag's it would look new, and bring back what was deleted.
  for (const path of scan.passedOver ?? []) {
    if (!ledger.files[path] || files.entries.has(path)) continue
    if (files.unknown.has(path) || record.items[path]) continue
    const names = ledger.local[source.id] ?? []
    if (!names.includes(path)) ledger.local[source.id] = [...names, path]
  }

  for (const path of paths) {
    if (files.unknown.has(path)) continue
    const entry = files.entries.get(path)
    if (scan.isUnclear(path)) {
      if (entry) applied.behind.push(path)
      continue
    }
    const current = scan.found.get(path)
    const item = record.items[path]
    const state = current?.hash ?? null
    const baseline = baselineOf(ledger, source.id, path)
    const isLocal = isLocalOnly(ledger, source.id, path)
    const old = ledger.files[path]?.entry
    // The bag's version of before, in a place that comes back later.
    const isOld =
      baseline === undefined &&
      current !== undefined &&
      old !== undefined &&
      sameEntry(current.entry, old)
    // From before the server went back, or from another bag.
    const isMarked = item?.before !== undefined && baseline === item.hash
    const isLeft = isMarked && state === item.before && files.isReadOnly
    const isUntouched =
      state === baseline ||
      isLocal ||
      isLeft ||
      isOld ||
      isFromPull(ledger, path, current) ||
      (state === null && (baseline === undefined || isMarked || !recorded))

    const bytes = entry && files.bytesOf(entry)
    const takes = !bytes || source.takes(path, bytes)
    const isSame = entry && current && sameEntry(current.entry, entry)
    // A file that an uninstall which was cut off still has to take away.
    const before = ledger.uninstalling[source.id]?.items[path]
    const wasOurs = before?.created === true && before.hash === state
    if (isSame && takes && !current.isOutside) {
      record.items[path] = itemOf(entry, current, item, wasOurs)
      continue
    }
    if (entry && !bytes) {
      applied.behind.push(path)
      continue
    }
    const next = entry && bytes && takes ? { entry, bytes } : null
    if (!next) {
      if (!current) {
        // It may still be in there, and is ours to take out later.
        if (item && scan.unread) applied.behind.push(path)
        else delete record.items[path]
        continue
      }
      // Never sent and never received: it is only the user's.
      if (!item && baseline === undefined) continue
      // No other place has it, and from here it cannot be sent.
      if (isLeft) continue
    }
    if (isUntouched) {
      const isOwn = (isLocal && !isOld && current !== undefined) || isLeft
      operations.push({ path, current, item, next, isOwn })
      if (isOwn)
        replaced.set(
          path,
          isLeft
            ? "the bag has another version, which took its place, and a copy of the one here is in ~/.agentbag/backup"
            : "was here before it was switched on. The bag's version took its place, and a copy of yours is in ~/.agentbag/backup"
        )
    } else if (!current) keep(path, "was removed here")
    else if (next && baseline === undefined)
      keep(path, "was here before, the bag has another version")
    else if (next) keep(path, "was edited here, the bag has another version")
    else keep(path, "was edited here, the bag no longer has it")
  }

  if (operations.length === 0 && !source.id.startsWith("instructions:")) {
    record.identity = scan.identity
    return
  }
  const outcomes = await source.commit(operations, files.packs)
  for (const { path, current, item, next } of operations) {
    const outcome = outcomes.get(path)
    const what = `${path} for ${clean(source.label)}`
    if (!outcome || outcome.kind === "refused") {
      applied.behind.push(path)
      const why = outcome?.why ?? "could not be written"
      applied.notes.push({ kind: "kept", what, why })
    } else if (outcome.kind === "unsupported")
      applied.notes.push({ kind: "skipped", what, why: outcome.why })
    else if (!next) {
      delete record.items[path]
      applied.removed.push(path)
    } else {
      const { hash, key, read, note, wasThere } = outcome
      record.items[path] = {
        hash,
        entry: next.entry,
        created: item ? item.created : current === undefined && !wasThere,
        ...(key === undefined ? {} : { key }),
        ...(read === undefined ? {} : { read }),
      }
      applied.written.push(path)
      const why = replaced.get(path)
      if (why) applied.notes.push({ kind: "skipped", what, why })
      if (note) applied.notes.push({ kind: "skipped", what, why: note })
    }
  }
  record.identity = scan.identity ?? (await source.scan()).identity
}

function itemOf(
  entry: FileEntry,
  found: Found,
  old: Item | undefined,
  wasOurs: boolean
): Item {
  return {
    hash: found.hash,
    entry,
    created: old?.created ?? wasOurs,
    ...(found.key === undefined ? {} : { key: found.key }),
    ...(found.read === undefined ? {} : { read: found.read }),
  }
}
