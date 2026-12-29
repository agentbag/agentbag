import { z } from "zod"
import { sha256Hex } from "./hash.ts"
import { ItemName, SafePath } from "./paths.ts"

export const Sha256 = z.string().regex(/^[0-9a-f]{64}$/)
export type Sha256 = z.infer<typeof Sha256>

export type FileEntry = { sha256: Sha256; size: number; exec?: true }

const fileFields = {
  sha256: Sha256,
  size: z.int().nonnegative(),
  /** Read as any boolean, though only `true` is ever written. */
  exec: z.boolean().optional(),
}
export const FileEntry = z.object(fileFields).transform(fileEntry)

/** A file as a machine receives it. `source` is `OWN_SOURCE` or a pack's slug. */
export const ResolvedFile = z
  .object({ ...fileFields, source: z.string() })
  .transform(({ source, ...file }) => ({ ...fileEntry(file), source }))
export type ResolvedFile = z.infer<typeof ResolvedFile>

/** Hides a file that a pack supplies at the same path. */
export const Tombstone = z.object({ deleted: z.literal(true) })
export type Tombstone = z.infer<typeof Tombstone>

/** A bag's own files by path. */
export const Manifest = z.record(z.string(), z.union([Tombstone, FileEntry]))
export type Manifest = z.infer<typeof Manifest>

/**
 * Stands for an entry of a kind that a later server knows and this tool does
 * not. Skip its path: never write, push or delete there.
 */
export const UnknownEntry = z
  .unknown()
  .transform((): { unknown: true } => ({ unknown: true }))
export type UnknownEntry = z.infer<typeof UnknownEntry>

/**
 * A manifest as a tool receives it. Paths are plain text here because a later
 * server may know more of them: check `isSafePath` before writing one to disk.
 */
export const ReceivedManifest = z.record(
  z.string(),
  z.union([Tombstone, FileEntry, UnknownEntry])
)
export type ReceivedManifest = z.infer<typeof ReceivedManifest>

/** A pack in a bag. `pin` is a release, or `null` to follow the latest. */
export const PackRef = z.object({
  slug: ItemName,
  pin: z.string().min(1).max(64).nullable(),
})
export type PackRef = z.infer<typeof PackRef>

/**
 * One change to a bag's own files. `delete` means the file should be gone, also
 * when a pack supplies it. `reset` drops the bag's own file or marker, so the
 * pack's file shows again.
 */
export const Change = z.discriminatedUnion("op", [
  z.strictObject({
    path: SafePath,
    op: z.literal("put"),
    sha256: Sha256,
    size: z.int().nonnegative(),
    exec: z.literal(true).optional(),
  }),
  z.strictObject({ path: SafePath, op: z.literal("delete") }),
  z.strictObject({ path: SafePath, op: z.literal("reset") }),
])
export type Change = z.infer<typeof Change>

export function isTombstone(
  entry: FileEntry | Tombstone | UnknownEntry
): entry is Tombstone {
  return "deleted" in entry
}

export function isUnknownEntry(
  entry: FileEntry | Tombstone | UnknownEntry
): entry is UnknownEntry {
  return "unknown" in entry
}

/** The same content and executable bit. The size follows from the content. */
export function sameEntry(
  a: FileEntry | Tombstone | undefined,
  b: FileEntry | Tombstone | undefined
): boolean {
  if (!a || !b) return a === b
  if (isTombstone(a) || isTombstone(b)) return isTombstone(a) && isTombstone(b)
  return a.sha256 === b.sha256 && a.exec === b.exec
}

/** Identifies the content of a manifest and, when given, of its pack list. */
export async function manifestTag(
  manifest: Manifest,
  packs: PackRef[] = []
): Promise<string> {
  const entries = sortedPaths(manifest).map((path) => {
    const entry = manifest[path] as FileEntry | Tombstone
    return isTombstone(entry)
      ? [path, null]
      : [path, entry.sha256, entry.size, entry.exec === true]
  })
  const list = packs.map(({ slug, pin }) => [slug, pin])
  return sha256Hex(JSON.stringify([entries, list]))
}

/**
 * The changes that turn one manifest of own files into another, for an undo or
 * a restore. A path that is absent from `to` gives a `reset`, a path that is a
 * tombstone there gives a `delete`. For the files on a machine, where an absent
 * path means that the user deleted it, use `localChanges`.
 */
export function diffManifests(from: Manifest, to: Manifest): Change[] {
  return sortedPaths({ ...from, ...to }).flatMap((path): Change[] => {
    const entry = entryAt(to, path)
    if (sameEntry(entryAt(from, path), entry)) return []
    if (!entry) return [{ path, op: "reset" }]
    if (isTombstone(entry)) return [{ path, op: "delete" }]
    return [{ path, op: "put", ...fileEntry(entry) }]
  })
}

/**
 * What the user changed on a machine. `ledger` holds the files as they were
 * last written there, from the bag and its packs alike, and `disk` as they are
 * now. A file that is gone gives a `delete`, which hides it when a pack supplies
 * it. Leave a path out of both when its absence says nothing: a folder that is
 * missing, or an entry this tool does not know.
 */
export function localChanges(ledger: Manifest, disk: Manifest): Change[] {
  const fileAt = (files: Manifest, path: string) => {
    const entry = entryAt(files, path)
    return entry && !isTombstone(entry) ? entry : undefined
  }
  return sortedPaths({ ...ledger, ...disk }).flatMap((path): Change[] => {
    const now = fileAt(disk, path)
    if (sameEntry(fileAt(ledger, path), now)) return []
    return [
      now ? { path, op: "put", ...fileEntry(now) } : { path, op: "delete" },
    ]
  })
}

/** The paths that the bag's packs supply: a Set, or a Map of their files. */
export type PackPaths = { has(path: string): boolean }

export function applyChanges(
  manifest: Manifest,
  changes: Change[],
  packPaths: PackPaths
): Manifest {
  // A Map, because a path may be a name every object has ("constructor").
  const entries = new Map(Object.entries(manifest))
  for (const change of changes) {
    const { path } = change
    if (change.op === "put") entries.set(path, fileEntry(change))
    else if (change.op === "delete" && packPaths.has(path))
      entries.set(path, { deleted: true })
    else entries.delete(path)
  }
  return Object.fromEntries(entries)
}

/** Only the fields of a file entry, without an `exec` that is not set. */
export function fileEntry({
  sha256,
  size,
  exec,
}: {
  sha256: Sha256
  size: number
  exec?: boolean | undefined
}): FileEntry {
  return exec ? { sha256, size, exec } : { sha256, size }
}

function entryAt(
  manifest: Manifest,
  path: string
): FileEntry | Tombstone | undefined {
  return Object.hasOwn(manifest, path) ? manifest[path] : undefined
}

function sortedPaths(manifest: Manifest): string[] {
  return Object.keys(manifest).sort()
}
