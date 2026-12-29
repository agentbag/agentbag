import {
  diffManifests,
  type FileEntry,
  isTombstone,
  type Manifest,
  type PackRef,
  sameEntry,
  type Tombstone,
  type VersionKind,
} from "@agentbag/contract"
import { createTwoFilesPatch, FILE_HEADERS_ONLY } from "diff"
import { and, asc, between, desc, eq, inArray, lt, ne, sql } from "drizzle-orm"
import { db } from "../db"
import {
  bag,
  bagVersion,
  blob,
  machine,
  pack,
  packBlob,
  packRelease,
} from "../db/schema"
import { describesItem, filesOf, fitGroups, groupItems } from "./bagContents"
import * as bags from "./bags"
import { limitsFor } from "./entitlements"
import * as machines from "./machines"
import { layer, releasesOf } from "./packs"
import * as versions from "./versions"

/*
 * What the Bag screen reads. Nothing here writes. Every query on a bag, a
 * version or a content filters on the account.
 */

const HISTORY_PAGE = 20
/** Enough for the front matter of a skill and for a server or a hook. */
const TEXT_START_BYTES = 16_384
/** A page that shows more lines than this gets slow. */
const MOST_LINES = 2_000
const MOST_SKIPPED = 20

/** Starts the message of a version that dropped an own file for the pack's. */
export const PACK_VERSION_MESSAGE = "Went back to the pack's version of"

export type VersionAuthor =
  | { type: "machine"; name: string }
  | { type: "removed-machine" }
  | { type: "website" }

function authorOf(row: {
  machine: { name: string } | null
  kind: VersionKind
  message: string | null
}): VersionAuthor {
  if (row.machine) return { type: "machine", name: row.machine.name }
  // A machine's syncs lose their machine when it is removed.
  return row.kind === "sync" && !row.message?.startsWith(PACK_VERSION_MESSAGE)
    ? { type: "removed-machine" }
    : { type: "website" }
}

/** The head as the page's header shows it, whatever the history window. */
async function headVersion(accountId: string, bagId: string) {
  const [row] = await db
    .select({
      seq: bagVersion.seq,
      tag: bagVersion.tag,
      kind: bagVersion.kind,
      message: bagVersion.message,
      restoredSeq: bagVersion.restoredSeq,
      createdAt: bagVersion.createdAt,
      machine: { name: machine.name },
    })
    .from(bag)
    .innerJoin(
      bagVersion,
      and(
        eq(bagVersion.bagId, bag.id),
        eq(bagVersion.accountId, bag.accountId),
        eq(bagVersion.seq, bag.headSeq)
      )
    )
    .leftJoin(
      machine,
      and(
        eq(machine.id, bagVersion.machineId),
        eq(machine.accountId, bagVersion.accountId)
      )
    )
    .where(and(eq(bag.accountId, accountId), eq(bag.id, bagId)))
  return row ?? null
}

export type UndoTarget =
  | { status: "possible"; seq: number }
  | { status: "first" }
  | { status: "expired" }

/**
 * Where an undo leads: to the newest version before the head, or before what the
 * head restored, that holds something else. A version that only records a
 * conflict holds the same as the one before it.
 */
export async function undoTarget(
  accountId: string,
  bagId: string
): Promise<{ headSeq: number; target: UndoTarget }> {
  const head = await headVersion(accountId, bagId)
  if (!head) return { headSeq: 0, target: { status: "first" } }
  const [before] = await db
    .select({ seq: bagVersion.seq })
    .from(bagVersion)
    .where(
      and(
        eq(bagVersion.accountId, accountId),
        eq(bagVersion.bagId, bagId),
        lt(bagVersion.seq, head.restoredSeq ?? head.seq),
        ne(bagVersion.tag, head.tag)
      )
    )
    .orderBy(desc(bagVersion.seq))
    .limit(1)
  if (!before) return { headSeq: head.seq, target: { status: "first" } }
  const { seq } = before
  const inWindow = await isListed(accountId, bagId, seq)
  const target = inWindow
    ? { status: "possible" as const, seq }
    : { status: "expired" as const }
  return { headSeq: head.seq, target }
}

async function versionInWindow(accountId: string, bagId: string, seq: number) {
  const page = { before: seq + 1, limit: 1 }
  const [row] = await versions.list(accountId, bagId, page)
  return row?.seq === seq ? row : null
}

async function isListed(accountId: string, bagId: string, seq: number) {
  return seq > 0 && (await versionInWindow(accountId, bagId, seq)) !== null
}

/** `slug` picks a bag; without one, or with an unknown one, it is the oldest. */
export async function screen(accountId: string, slug?: string) {
  const all = await bags.list(accountId)
  const shown = all.find((each) => each.slug === slug) ?? all[0]
  if (!shown) return null
  const [head, state, undo, installed, limits] = await Promise.all([
    headVersion(accountId, shown.id),
    bags.headOf(accountId, shown.id),
    undoTarget(accountId, shown.id),
    machines.list(accountId),
    limitsFor(accountId),
  ])
  const { groups, skipped } = await contentsNow(accountId, state)
  return {
    bags: all.map(({ id, name, slug }) => ({ id, name, slug })),
    bag: {
      id: shown.id,
      name: shown.name,
      slug: shown.slug,
      readOnly: shown.readOnly,
    },
    head: head && {
      seq: head.seq,
      createdAt: head.createdAt,
      author: authorOf(head),
    },
    undo: undo.target,
    historyDays: limits.historyDays,
    /** Whether the plan has room for one more bag. */
    canCreate: limits.bags === null || all.length < limits.bags,
    groups: fitGroups(groups),
    skipped: skipped.slice(0, MOST_SKIPPED),
    skippedCount: skipped.length,
    /** By the name of the skill. */
    origins: state.origins,
    machines: installed
      .filter((each) => each.bagId === shown.id && each.signedIn)
      .map(({ id, name, os, lastSyncAt, readOnly }) => ({
        id,
        name,
        os,
        lastSyncAt,
        readOnly,
      })),
  }
}

export type BagScreen = NonNullable<Awaited<ReturnType<typeof screen>>>

/** All items of a bag as it is now, in groups, and its packs in their order. */
export async function contentsNow(accountId: string, state: State) {
  const { files, skipped, packs } = await currentFiles(accountId, state)
  return { groups: await groupsOf(accountId, files), skipped, packs }
}

/** Files as items, with what each item says about itself. */
export async function groupsOf(
  accountId: string,
  files: Awaited<ReturnType<typeof currentFiles>>["files"]
) {
  const texts = await startsOfTexts(
    accountId,
    files.filter(({ path }) => describesItem(path)).map((file) => file.sha256)
  )
  return groupItems(files, texts)
}

/** The names of these packs, by slug. */
export async function packNames(slugs: string[]) {
  if (slugs.length === 0) return new Map<string, string>()
  const rows = await db
    .select({ slug: pack.slug, name: pack.name })
    .from(pack)
    .where(inArray(pack.slug, slugs))
  return new Map(rows.map(({ slug, name }) => [slug, name]))
}

/** The files of a bag as it is now, and the packs' files it has no place for. */
async function currentFiles(accountId: string, { packs, manifest }: State) {
  const [releases, names] = await Promise.all([
    releasesOf(accountId, packs),
    packNames(packs.map(({ slug }) => slug)),
  ])
  const inOrder = releases.map(({ slug }) => ({
    slug,
    name: names.get(slug) ?? slug,
  }))
  const skipped = layer(releases, manifest).skipped.map(({ path, source }) => ({
    path,
    pack: names.get(source) ?? source,
  }))
  const files = filesOf(
    releases,
    inOrder.map(({ name }) => name),
    manifest
  )
  return { files, skipped, packs: inOrder }
}

// Contents

/**
 * The first bytes of some contents as text. The hashes come from the manifests
 * of the account's own bags and of the packs in them, never from a request.
 */
async function startsOfTexts(accountId: string, hashes: string[]) {
  if (hashes.length === 0) return new Map<string, string>()
  const start = (column: typeof blob.bytes | typeof packBlob.bytes) =>
    sql<Uint8Array>`substring(${column} from 1 for ${sql.raw(String(TEXT_START_BYTES))})`
  const [packed, own] = await Promise.all([
    db
      .select({ sha256: packBlob.sha256, bytes: start(packBlob.bytes) })
      .from(packBlob)
      .where(inArray(packBlob.sha256, hashes)),
    db
      .select({ sha256: blob.sha256, bytes: start(blob.bytes) })
      .from(blob)
      .where(and(eq(blob.accountId, accountId), inArray(blob.sha256, hashes))),
  ])
  return new Map(
    [...packed, ...own].map(({ sha256, bytes }) => [
      sha256,
      new TextDecoder().decode(bytes),
    ])
  )
}

/** One content, or `null` when it is no longer stored. */
export async function contentOf(accountId: string, sha256: string) {
  const [own] = await db
    .select({ bytes: blob.bytes })
    .from(blob)
    .where(and(eq(blob.accountId, accountId), eq(blob.sha256, sha256)))
  if (own) return own.bytes
  const [packed] = await db
    .select({ bytes: packBlob.bytes })
    .from(packBlob)
    .where(eq(packBlob.sha256, sha256))
  return packed?.bytes ?? null
}

/** What a page shows of a file. */
export function viewOf(bytes: Uint8Array, whole = false): FileView {
  const text = textOf(bytes)
  if (text === null) return { status: "binary", size: bytes.length }
  return {
    status: "text",
    ...(whole ? { text, cut: false } : firstLines(text)),
  }
}

/** `null` for bytes that are not text. */
function textOf(bytes: Uint8Array) {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    return text.includes("\0") ? null : text
  } catch {
    return null
  }
}

function firstLines(text: string) {
  const lines = text.split("\n", MOST_LINES + 1)
  if (lines.length <= MOST_LINES) return { text, cut: false }
  return { text: lines.slice(0, MOST_LINES).join("\n"), cut: true }
}

export type FileView =
  | { status: "text"; text: string; cut: boolean }
  | { status: "binary"; size: number }
  | { status: "gone" }

/** With the hash of what is shown: the bag may be newer than the page. */
type BagFileView =
  | Exclude<FileView, { status: "text" }>
  | (Extract<FileView, { status: "text" }> & { sha256: string })

/**
 * One file of a bag as it is now, or the pack's file that the bag hides. A long
 * text is cut, unless `whole` asks for all of it: to edit it, for example.
 */
export async function file(
  accountId: string,
  bagId: string,
  path: string,
  { whole = false } = {}
): Promise<BagFileView> {
  const { files } = await currentFiles(
    accountId,
    await bags.headOf(accountId, bagId)
  )
  const found = files.find((each) => each.path === path)
  const bytes = found && (await contentOf(accountId, found.sha256))
  if (!bytes) return { status: "gone" }
  const view = viewOf(bytes, whole)
  return view.status === "text" ? { ...view, sha256: found.sha256 } : view
}

// History

type State = { manifest: Manifest; packs: PackRef[] }
const NOTHING: State = { manifest: {}, packs: [] }

async function statesOf(
  accountId: string,
  bagId: string,
  from: number,
  to: number
) {
  const rows = await db
    .select({
      seq: bagVersion.seq,
      manifest: bagVersion.manifest,
      packs: bagVersion.packs,
    })
    .from(bagVersion)
    .where(
      and(
        eq(bagVersion.accountId, accountId),
        eq(bagVersion.bagId, bagId),
        between(bagVersion.seq, from, to)
      )
    )
  return new Map<number, State>(rows.map((row) => [row.seq, row]))
}

function summaryOf(row: Awaited<ReturnType<typeof versions.list>>[number]) {
  const { seq, kind, message, createdAt, restoredSeq, conflicts } = row
  return {
    seq,
    kind,
    message,
    createdAt,
    restoredSeq,
    conflictCount: conflicts.length,
    author: authorOf(row),
  }
}

/** Old versions are deleted one day, so the one before a version may be gone. */
function parentOf(states: Map<number, State>, seq: number) {
  return seq === 1 ? NOTHING : states.get(seq - 1)
}

/** How many files a version changed. `null` without the one before it. */
function fileCountOf(states: Map<number, State>, seq: number) {
  const [before, after] = [parentOf(states, seq), states.get(seq)]
  if (!before || !after) return null
  return diffManifests(before.manifest, after.manifest).length
}

/**
 * Newest first, inside the history window. `before` is the last one shown. A
 * short page is not the end, so `next` may lead to an empty one.
 */
export async function history(
  accountId: string,
  bagId: string,
  before?: number
) {
  const limit = HISTORY_PAGE
  const page = await versions.list(accountId, bagId, { before, limit })
  const [first, last] = [page[0], page.at(-1)]
  if (!first || !last) return { versions: [], next: null }
  const states = await statesOf(accountId, bagId, last.seq - 1, first.seq)
  return {
    versions: page.map((row) => ({
      ...summaryOf(row),
      fileCount: fileCountOf(states, row.seq),
    })),
    next: last.seq > 1 ? last.seq : null,
  }
}

export type VersionSummary = Awaited<
  ReturnType<typeof history>
>["versions"][number]

type Entry = FileEntry | Tombstone | undefined

function entryAt(manifest: Manifest, path: string): Entry {
  return Object.hasOwn(manifest, path) ? manifest[path] : undefined
}

/** The packs of a version, each pinned to its latest release at that time. */
async function pinnedAt(accountId: string, packs: PackRef[], at: Date) {
  const unpinned = packs.filter(({ pin }) => pin === null)
  if (unpinned.length === 0) return packs
  const [today, rows] = await Promise.all([
    releasesOf(accountId, unpinned),
    db
      .select({
        slug: pack.slug,
        version: packRelease.version,
        createdAt: packRelease.createdAt,
      })
      .from(packRelease)
      .innerJoin(pack, eq(pack.id, packRelease.packId))
      .where(
        inArray(
          pack.slug,
          unpinned.map(({ slug }) => slug)
        )
      )
      // Ids are ordered by time.
      .orderBy(asc(packRelease.id)),
  ])
  return packs.map(({ slug, pin }) => {
    if (pin !== null) return { slug, pin }
    const all = rows.filter((row) => row.slug === slug)
    const newest = today.find((release) => release.slug === slug)?.version
    // Never past today's: a paid pack stands still after Pro ended.
    const last = all.findIndex(({ version }) => version === newest)
    const then = all
      .slice(0, last + 1)
      .filter(({ createdAt }) => createdAt <= at)
      .at(-1)
    return { slug, pin: (then ?? all[0])?.version ?? null }
  })
}

/**
 * What a machine had at each path: the bag's own file or the pack's, from the
 * releases of the time `at`.
 */
async function filesAt(
  accountId: string,
  { manifest, packs }: State,
  at: Date
) {
  const pinned = await pinnedAt(accountId, packs, at)
  const releases = await releasesOf(accountId, pinned)
  const files = new Map(Object.entries(layer(releases, manifest).files))
  return (path: string) => files.get(path)
}

/** Whether a file can be put back, and from which version. */
export type FileRestore =
  | { status: "possible"; seq: number }
  | { status: "current" }
  | { status: "expired" }

/** One version with the files it changed. `null` outside the history window. */
export async function version(accountId: string, bagId: string, seq: number) {
  const row = await versionInWindow(accountId, bagId, seq)
  if (!row) return null
  const [states, head, hasParent] = await Promise.all([
    statesOf(accountId, bagId, seq - 1, seq),
    bags.headOf(accountId, bagId),
    isListed(accountId, bagId, seq - 1),
  ])
  const after = states.get(seq) ?? NOTHING
  const parent = parentOf(states, seq)
  // Without the version before it, nothing is known about what it changed.
  const before = parent ?? after
  const [fileBefore, fileAfter] = await Promise.all([
    filesAt(accountId, before, row.createdAt),
    filesAt(accountId, after, row.createdAt),
  ])

  const files = diffManifests(before.manifest, after.manifest).map(
    ({ path }) => {
      const status = !fileAfter(path)
        ? ("removed" as const)
        : fileBefore(path)
          ? ("changed" as const)
          : ("added" as const)
      // A file that this version removed comes back from the one before it.
      const [source, from] =
        status === "removed" ? [before, seq - 1] : [after, seq]
      const now = entryAt(head.manifest, path)
      const restore: FileRestore = sameEntry(
        entryAt(source.manifest, path),
        now
      )
        ? { status: "current" }
        : from === seq || hasParent
          ? { status: "possible", seq: from }
          : { status: "expired" }
      return { path, status, restore }
    }
  )

  return {
    ...summaryOf(row),
    isCurrent: row.tag === head.tag,
    parentKept: parent !== undefined,
    fileCount: parent ? files.length : null,
    files,
    packs: packChanges(
      before.packs,
      after.packs,
      await packNames([...before.packs, ...after.packs].map((ref) => ref.slug))
    ),
    conflicts: row.conflicts.map(({ path, winner, kept, replaced }) => ({
      path,
      winner,
      keptIsFile: kept !== null && !isTombstone(kept),
      replacedIsFile: replaced !== null && !isTombstone(replaced),
      restored: sameEntry(replaced ?? undefined, entryAt(head.manifest, path)),
    })),
  }
}

export type VersionDetail = NonNullable<Awaited<ReturnType<typeof version>>>

function packChanges(
  before: PackRef[],
  after: PackRef[],
  names: Map<string, string>
) {
  const pins = (list: PackRef[]) =>
    new Map(list.map(({ slug, pin }) => [slug, pin ?? "the latest release"]))
  const [old, now] = [pins(before), pins(after)]
  return [...new Set([...old.keys(), ...now.keys()])].flatMap((slug) => {
    const name = names.get(slug) ?? slug
    const [from, to] = [old.get(slug), now.get(slug)]
    if (from === to) return []
    if (from === undefined) return [`Added the pack ${name}`]
    if (to === undefined) return [`Removed the pack ${name}`]
    return [`Moved the pack ${name} from ${from} to ${to}`]
  })
}

export type FileChange =
  | { status: "text"; patch: string; cut: boolean }
  /** `null` where that side has no file. */
  | { status: "binary"; before: number | null; after: number | null }
  | { status: "gone" }

/**
 * What one version did to one file. With `replaced` it is what restoring the
 * other side of a conflict would do to the side that was kept.
 */
export async function fileChange(
  accountId: string,
  bagId: string,
  seq: number,
  path: string,
  compare: "parent" | "replaced"
): Promise<FileChange> {
  const row = await versionInWindow(accountId, bagId, seq)
  if (!row) return { status: "gone" }
  const states = await statesOf(accountId, bagId, seq - 1, seq)
  const at = row.createdAt
  const fileAfter = await filesAt(accountId, states.get(seq) ?? NOTHING, at)
  let before: FileEntry | undefined
  let after: FileEntry | undefined
  if (compare === "parent") {
    const parent = parentOf(states, seq)
    if (!parent) return { status: "gone" }
    const fileBefore = await filesAt(accountId, parent, at)
    before = fileBefore(path)
    after = fileAfter(path)
  } else {
    const conflict = row.conflicts.find((each) => each.path === path)
    if (!conflict) return { status: "gone" }
    const { replaced } = conflict
    before = fileAfter(path)
    after = replaced && !isTombstone(replaced) ? replaced : undefined
  }

  const [old, now] = await Promise.all(
    [before, after].map((entry) =>
      entry ? contentOf(accountId, entry.sha256) : undefined
    )
  )
  if (old === null || now === null) return { status: "gone" }
  const [oldText, newText] = [old && textOf(old), now && textOf(now)]
  if (oldText === null || newText === null) {
    const sizes = { before: before?.size ?? null, after: after?.size ?? null }
    return { status: "binary", ...sizes }
  }
  const { text, cut } = firstLines(patchOf(path, oldText ?? "", newText ?? ""))
  return { status: "text", patch: text, cut }
}

/**
 * A unified patch, empty when no line differs. Everything that a reader may take
 * for the end of a line ends one here, so that no text hides behind another.
 */
export function patchOf(path: string, oldText: string, newText: string) {
  const [before, after] = [oldText, newText].map((text) =>
    text.replace(/\r\n?|[\u2028\u2029]/g, "\n")
  ) as [string, string]
  if (before === after) return ""
  if (before !== "" && after !== "") {
    const patch = createTwoFilesPatch(
      path,
      path,
      before,
      after,
      undefined,
      undefined,
      {
        context: 3,
        // Two long texts with little in common take seconds to compare.
        maxEditLength: 2_000,
        timeout: 200,
        headerOptions: FILE_HEADERS_ONLY,
      }
    )
    if (patch !== undefined) return patch.includes("\n@@ ") ? patch : ""
  }
  const [old, now] = [linesOf(before), linesOf(after)]
  const range = (lines: string[]) => `${lines.length && 1},${lines.length}`
  return [
    `--- ${path}`,
    `+++ ${path}`,
    `@@ -${range(old)} +${range(now)} @@`,
    ...old.map((line) => `-${line}`),
    ...now.map((line) => `+${line}`),
  ].join("\n")
}

function linesOf(text: string) {
  if (text === "") return []
  return text.replace(/\n$/, "").split("\n")
}
