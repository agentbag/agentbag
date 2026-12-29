import {
  type Change,
  type FileEntry,
  fileEntry,
  isTombstone,
  type Manifest,
  type PackPaths,
  type Sha256,
  sameEntry,
  type Tombstone,
} from "./manifest.ts"

/**
 * A path that both sides changed differently. `kept` is the entry in the merged
 * manifest and `replaced` the one that lost, whole, so that either can be put
 * back. A tombstone is that side's "deleted" marker, and `null` means that it
 * has no file of the bag's own.
 */
export type Conflict = {
  path: string
  winner: "incoming" | "head"
  kept: FileEntry | Tombstone | null
  replaced: FileEntry | Tombstone | null
}

type State = FileEntry | Tombstone | undefined

/**
 * Merges a push into the head of a bag. `changes` were made on top of `base`,
 * and `packFiles` holds the files that the bag's packs supply. A file that is
 * the same as the pack's stays the pack's: it does not become the bag's own.
 *
 * `changed` says whether a new version has to be stored: the manifest differs
 * from the head, or incoming content lost and must stay restorable.
 */
export function mergeChanges(input: {
  base: Manifest
  head: Manifest
  changes: Change[]
  /** The machine never pulled, so on a conflict the head wins. */
  baseIsEmpty: boolean
  packFiles: ReadonlyMap<string, FileEntry>
}): { manifest: Manifest; conflicts: Conflict[]; changed: boolean } {
  const { changes, baseIsEmpty, packFiles } = input
  const base = new Map(baseIsEmpty ? [] : Object.entries(input.base))
  const merged = new Map(Object.entries(input.head))
  const conflicts: Conflict[] = []
  let changed = false

  for (const change of changes) {
    const { path } = change
    const head = merged.get(path)
    const incoming = stateAfter(change, head, packFiles)
    const before = base.get(path)
    if (sameEntry(incoming, head) || sameEntry(incoming, before)) continue
    const current = head ?? packFiles.get(path)
    if (change.op === "put" && sameEntry(incoming, current)) continue

    const incomingSha = contentOf(incoming)
    const headSha = contentOf(head)

    if (baseIsEmpty && current) {
      // The same content without its executable bit loses nothing.
      if (!incomingSha || incomingSha === contentOf(current)) continue
      conflicts.push({
        path,
        winner: "head",
        kept: head ?? null,
        replaced: incoming ?? null,
      })
      changed = true
      continue
    }

    if (!sameEntry(head, before)) {
      const winner = !incomingSha && headSha ? "head" : "incoming"
      const [kept, replaced] =
        winner === "head" ? [head, incoming] : [incoming, head]
      conflicts.push({
        path,
        winner,
        kept: kept ?? null,
        replaced: replaced ?? null,
      })
      if (winner === "head") continue
    }

    if (incoming) merged.set(path, incoming)
    else merged.delete(path)
    changed = true
  }

  return { manifest: Object.fromEntries(merged), conflicts, changed }
}

/** What the incoming side wants at the path of a change. */
function stateAfter(change: Change, head: State, packPaths: PackPaths): State {
  if (change.op === "put") return fileEntry(change)
  if (change.op === "reset") return undefined
  // A marker stays when its pack has left the list: the file is gone already.
  return packPaths.has(change.path) || (head && isTombstone(head))
    ? { deleted: true }
    : undefined
}

function contentOf(state: State): Sha256 | null {
  return state && !isTombstone(state) ? state.sha256 : null
}

/**
 * The files a machine receives: each pack over the ones before it, then the
 * bag's own files. `source` is the index of the pack, or `own`.
 */
export function resolveFiles(
  packLayers: Manifest[],
  own: Manifest
): Record<string, FileEntry & { source: "own" | number }> {
  const files = new Map<string, FileEntry & { source: "own" | number }>()
  const addLayer = (layer: Manifest, source: "own" | number) => {
    for (const [path, entry] of Object.entries(layer))
      if (isTombstone(entry)) files.delete(path)
      else files.set(path, { ...fileEntry(entry), source })
  }
  packLayers.forEach(addLayer)
  addLayer(own, "own")
  return Object.fromEntries(files)
}
