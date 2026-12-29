import { createHash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import {
  type AddPackRequest,
  applyChanges,
  type Change,
  type Conflict,
  canonicalJson,
  DEFAULT_LIMITS,
  type FileEntry,
  findPathCollisions,
  isIgnoredPath,
  isTombstone,
  type Manifest,
  McpServer,
  manifestTag,
  mergeChanges,
  type PackRef,
  PLAN_LIMITS,
  Plugin,
  PluginSource,
  type PushVersionRequest,
  parseBagPath,
  pluginPath,
  type RemovePackRequest,
  type RestoreVersionRequest,
  type Tombstone,
  type VersionKind,
} from "@agentbag/contract"
import { and, desc, eq, gte, inArray, lt, type SQL, sql } from "drizzle-orm"
import { z } from "zod"
import { withoutCredentials } from "@/lib/server-form"
import { type Database, db, type Transaction } from "../db"
import {
  bag,
  bagChange,
  bagVersion,
  blob,
  machine,
  type SkillOrigins,
} from "../db/schema"
import { notifyBag } from "../live/notify"
import {
  assertWritableBag,
  type Head,
  headOf,
  isBaseKnown,
  lockBag,
  noSuchBag,
  ownsBag,
  wasHeadAfter,
} from "./bags"
import { stampBlobs, storageFull, storedBytes } from "./blobs"
import { historyStart, limitsFor, planFor } from "./entitlements"
import { ServiceError } from "./errors"
import { assertWritable, markActive } from "./machines"
import { find, packFilesOf, paidAmong, releasesOf } from "./packs"
import { limitAll } from "./rateLimits"
import { assertOn } from "./skillUpdates"

const HOUR = 60 * 60
/** How often an account may make a version. Each one is kept for long. */
const MOST_VERSIONS = [
  { name: "versions-hour", max: 60, seconds: HOUR },
  { name: "versions-day", max: 500, seconds: 24 * HOUR },
]
/** Counted besides those: a machine in a loop must not fill the history. */
const MOST_AGENT_VERSIONS = [
  { name: "agent-versions-day", max: 30, seconds: 24 * HOUR },
]
/** Apart from the machines, so that a person can undo what one does in a loop. */
const MOST_WEB_VERSIONS = [
  { name: "web-versions-hour", max: 60, seconds: HOUR },
  { name: "web-versions-day", max: 200, seconds: 24 * HOUR },
]
/**
 * An account over its storage limit may still delete, restore and change packs,
 * which makes versions too. Over this many times the limit it may only delete
 * files, and not often: the records of those versions take room as well.
 */
const HARD_STOP = 2
const MOST_VERSIONS_OVER = [
  { name: "versions-over-room", max: 20, seconds: 24 * HOUR },
]
/** A page of the history ends before its conflicts are larger than this. */
const LARGEST_PAGE = 2 * 1024 * 1024

/** Who changes a bag. `machineId` is `null` for a change on the website. */
export type Author = { accountId: string; machineId: string | null }

/** What a change is answered with, also when it arrives again. */
type Answer = {
  seq: number
  tag: string
  /** Not there in the answers from before it was given. */
  versionId?: string
  created: boolean
  conflicts: Conflict[]
  /** The paid packs that a restore did not bring back, because of the plan. */
  leftOut?: string[]
}

type NewVersion = {
  kind: VersionKind
  manifest: Manifest
  packs: PackRef[]
  conflicts?: Conflict[]
  restoredSeq?: number
  message?: string
  /** Without it, the skills that stay keep the origin they have. */
  origins?: SkillOrigins
}

/**
 * Inside the history window, newest first. A page may be shorter than `limit`
 * though older versions follow: only an empty one is the end.
 */
export async function list(
  accountId: string,
  bagId: string,
  { before, limit }: { before?: number; limit: number }
) {
  if (!(await ownsBag(accountId, bagId))) throw noSuchBag()
  const where = and(
    eq(bagVersion.accountId, accountId),
    eq(bagVersion.bagId, bagId),
    wasHeadAfter(await historyStart(accountId)),
    before === undefined ? undefined : lt(bagVersion.seq, before)
  )
  const sizes = await db
    .select({
      seq: bagVersion.seq,
      bytes: sql<number>`octet_length(${bagVersion.conflicts}::text)`,
    })
    .from(bagVersion)
    .where(where)
    .orderBy(desc(bagVersion.seq))
    .limit(limit)
  let last = sizes[0]?.seq
  if (last === undefined) return []
  let total = 0
  for (const { seq, bytes } of sizes) {
    total += bytes
    if (total > LARGEST_PAGE) break
    last = seq
  }
  return db
    .select({
      seq: bagVersion.seq,
      tag: bagVersion.tag,
      kind: bagVersion.kind,
      message: bagVersion.message,
      createdAt: bagVersion.createdAt,
      machine: { id: machine.id, name: machine.name },
      restoredSeq: bagVersion.restoredSeq,
      conflicts: bagVersion.conflicts,
    })
    .from(bagVersion)
    .leftJoin(
      machine,
      and(
        eq(machine.id, bagVersion.machineId),
        eq(machine.accountId, bagVersion.accountId)
      )
    )
    .where(and(where, gte(bagVersion.seq, last)))
    .orderBy(desc(bagVersion.seq))
    .limit(limit)
}

/**
 * Merges the changes that a machine or a person on the website made into the
 * head of a bag. With `seenSeq` it is refused when the head is another version
 * than that. `web` is for a change on the website, which a machine cannot say
 * over the API, and tells where the skills in it come from.
 */
export function push(
  author: Author,
  bagId: string,
  request: PushVersionRequest,
  seenSeq?: number,
  web?: { origins?: SkillOrigins }
) {
  const { accountId } = author
  const { baseSeq, baseId, changes, message, kind = "sync" } = request
  const ignored = changes.filter((c) => c.op === "put" && isIgnoredPath(c.path))
  if (ignored.length > 0) {
    const paths = ignored.map(({ path }) => path)
    throw new ServiceError("validation", "Some paths are never synced", {
      paths,
    })
  }
  return change(
    author,
    bagId,
    { type: "push", ...request },
    async (tx, head) => {
      if (kind === "agent") await assertOn(accountId, tx)
      if (!(await isBaseKnown(accountId, bagId, head.seq, request, tx))) {
        // A tool from before the ids gets the answer that it knows.
        const code = baseId ? "unknown_base" : "validation"
        throw new ServiceError(code, `The bag has no version ${baseSeq}`)
      }
      // A base outside the history window still merges. Once the cleanup has
      // deleted it, nobody can tell what the machine changed since: like one
      // that never pulled, it replaces nothing.
      const base =
        baseSeq === 0
          ? undefined
          : await versionOf(tx, accountId, bagId, baseSeq)
      const measured = await withStoredSizes(tx, accountId, changes)
      await refuseContents(tx, accountId, measured)
      const releases = await releasesOf(accountId, head.packs, tx)
      const { manifest, conflicts, changed } = mergeChanges({
        base: base?.manifest ?? {},
        head: head.manifest,
        changes: measured,
        baseIsEmpty: !base,
        packFiles: packFilesOf(releases),
      })
      const origins = { ...head.origins, ...web?.origins }
      // The same files may come from another commit now.
      const isSame = !web?.origins || isDeepStrictEqual(origins, head.origins)
      if (!changed && isSame) return { conflicts }
      if (kind === "agent" && conflicts.length > 0) {
        const message = "The skill was changed elsewhere since"
        throw new ServiceError("validation", message)
      }

      // What loses a conflict is stored too, though its content may be known.
      const known = new Set(contentsOf(head.manifest))
      const needsRoom = measured.some(
        (c) => c.op === "put" && (conflicts.length > 0 || !known.has(c.sha256))
      )
      const { packs } = head
      const pushed = { manifest, packs, conflicts, message, origins }
      // Deleting files is the way out of a full account.
      const freesRoom =
        conflicts.length === 0 && measured.every((c) => c.op === "delete")
      const version: NewVersion = { kind: web ? "web" : kind, ...pushed }
      return { version, needsRoom, freesRoom }
    },
    seenSeq
  )
}

/**
 * Brings back a version with its pack list, or one file: as it was in that
 * version, or what a conflict of that version replaced. With `seenSeq` it is
 * refused when the head is another version than that.
 */
export function restore(
  author: Author,
  bagId: string,
  seq: number,
  request: RestoreVersionRequest,
  seenSeq?: number
) {
  const { accountId } = author
  const { path, from } = request
  const operation = { type: "restore", seq, ...request }
  const make: Make = async (tx, head) => {
    const isInWindow = wasHeadAfter(await historyStart(accountId, tx))
    const target = await versionOf(tx, accountId, bagId, seq, isInWindow)
    if (!target) {
      throw new ServiceError("not_found", `There is no version ${seq}`)
    }
    if (path === undefined) {
      const { manifest, origins } = target
      if (target.tag === head.tag) return { conflicts: [] }
      await needBlobs(tx, accountId, contentsOf(manifest))
      const { packs, leftOut } = await packsToRestore(
        tx,
        accountId,
        target.packs,
        head.packs
      )
      const message =
        leftOut.length > 0
          ? `Left out what is part of Pro: ${leftOut.join(", ")}`
          : undefined
      const restored = { manifest, packs, restoredSeq: seq, message, origins }
      return { version: { kind: "undo", ...restored }, leftOut }
    }

    const entry =
      from === "replaced"
        ? target.conflicts.find((conflict) => conflict.path === path)?.replaced
        : (entryAt(target.manifest, path) ??
          (entryAt(head.manifest, path) && null))
    if (entry === undefined) {
      throw new ServiceError("not_found", `Version ${seq} has no such file`)
    }
    const [back] = await withStoredSizes(tx, accountId, [changeTo(path, entry)])
    const releases = await releasesOf(accountId, head.packs, tx)
    const manifest = applyChanges(
      head.manifest,
      back ? [back] : [],
      packFilesOf(releases)
    )
    // Without `restoredSeq`: the next undo takes back only this file.
    const message = `Restored ${path} from version ${seq}`
    // A skill that comes back this way comes from where it came from then. One
    // that is there already keeps its origin, or stays the user's own.
    const [, name = ""] = /^skills\/([^/]+)\/SKILL\.md$/.exec(path) ?? []
    const isBack = !holdsSkill(head.manifest, name)
    const origin = isBack && entryOf(target.origins, name)
    const origins = origin ? { ...head.origins, [name]: origin } : head.origins
    const restored = { manifest, packs: head.packs, message, origins }
    return { version: { kind: "undo", ...restored } }
  }
  return change(author, bagId, operation, make, seenSeq)
}

/**
 * The packs that bringing back a version takes out of the bag for good, by slug:
 * on Free a paid one cannot be added again.
 */
export async function lostByRestore(
  accountId: string,
  bagId: string,
  seq: number
) {
  const head = await headOf(accountId, bagId)
  if (PLAN_LIMITS[await planFor(accountId)].paidPacks) return []
  const target = await versionOf(db, accountId, bagId, seq)
  // The restore itself says that there is no such version.
  if (!target) return []
  const gone = head.packs
    .map(({ slug }) => slug)
    .filter((slug) => !target.packs.some((each) => each.slug === slug))
  if (gone.length === 0) return []
  const paid = await paidAmong(gone, db)
  return gone.filter((slug) => paid.has(slug))
}

/** On Free, a paid pack comes back only when the head still has it. */
async function packsToRestore(
  tx: Transaction,
  accountId: string,
  wanted: PackRef[],
  current: PackRef[]
) {
  const added = wanted
    .map(({ slug }) => slug)
    .filter((slug) => !current.some((each) => each.slug === slug))
  const { paidPacks } = PLAN_LIMITS[await planFor(accountId, tx)]
  if (paidPacks || added.length === 0) return { packs: wanted, leftOut: [] }
  const paid = await paidAmong(added, tx)
  return {
    packs: wanted.filter(({ slug }) => !paid.has(slug)),
    leftOut: added.filter((slug) => paid.has(slug)),
  }
}

/**
 * Puts a pack at the end of a bag's list. One that is there keeps its place and
 * gets the pin, or without one follows the latest release again.
 */
export function addPack(
  author: Author,
  bagId: string,
  request: AddPackRequest
) {
  const { accountId } = author
  const { slug, pin = null } = request
  return change(
    author,
    bagId,
    { type: "add", ...request },
    async (tx, head) => {
      const found = await find({ slug, pin }, tx)
      if (!found)
        throw new ServiceError("not_found", `There is no pack ${slug}`)
      const { paidPacks } = PLAN_LIMITS[await planFor(accountId, tx)]
      if (found.tier === "paid" && !paidPacks) {
        throw new ServiceError("forbidden_plan", "This pack is part of Pro")
      }
      if (!found.hasRelease) {
        const message = `The pack ${slug} has no release ${pin}`
        throw new ServiceError("not_found", message)
      }

      const { manifest } = head
      const old = head.packs.find((each) => each.slug === slug)
      if (old?.pin === pin) return { conflicts: [] }
      const packs = old
        ? head.packs.map((each) => (each === old ? { slug, pin } : each))
        : [...head.packs, { slug, pin }]
      let message = `Added the pack ${slug}`
      if (old) message = `The pack ${slug} follows the latest release`
      if (pin !== null) message = `Pinned the pack ${slug} to ${pin}`
      return { version: { kind: "pack", manifest, packs, message } }
    }
  )
}

/** Takes a pack out. What the user changed in its files stays the bag's own. */
export function removePack(
  author: Author,
  bagId: string,
  slug: string,
  { changeId }: RemovePackRequest
) {
  const operation = { type: "remove", slug, changeId }
  return change(author, bagId, operation, async (_tx, head) => {
    const { manifest, packs } = head
    const rest = packs.filter((each) => each.slug !== slug)
    if (rest.length === packs.length) {
      throw new ServiceError("not_found", `The bag has no pack ${slug}`)
    }
    const message = `Removed the pack ${slug}`
    return { version: { kind: "pack", manifest, packs: rest, message } }
  })
}

type Make = (
  tx: Transaction,
  head: Head
) => Promise<
  | {
      version: NewVersion
      needsRoom?: boolean
      freesRoom?: boolean
      leftOut?: string[]
    }
  | { conflicts: Conflict[] }
>

/**
 * Makes a change to a bag, once per change id. `operation` is all that was asked
 * for. `make` answers the version that follows the head, or only the conflicts
 * when there is nothing to store. With `needsRoom` it is refused when the
 * account is full. `seenSeq` is the head that the change is meant for.
 */
async function change(
  { accountId, machineId }: Author,
  bagId: string,
  operation: { type: string; changeId: string },
  make: Make,
  seenSeq?: number
): Promise<Answer> {
  const { changeId } = operation
  const requestHash = createHash("sha256")
    .update(canonicalJson(operation))
    .digest("hex")
  const answer = await db.transaction(async (tx): Promise<Answer> => {
    await lockBag(tx, accountId, bagId)
    const [known] = await tx
      .select({
        answer: bagChange.answer,
        requestHash: bagChange.requestHash,
      })
      .from(bagChange)
      .where(
        and(
          eq(bagChange.accountId, accountId),
          eq(bagChange.bagId, bagId),
          eq(bagChange.changeId, changeId)
        )
      )
    if (known) {
      // Changes from before the hashes were kept have none.
      if ((known.requestHash ?? requestHash) !== requestHash) {
        const message = "This change id was used for another change"
        throw new ServiceError("validation", message)
      }
      return known.answer as Answer
    }

    if (machineId) await assertWritable(tx, accountId, machineId)
    await assertWritableBag(tx, accountId, bagId)
    const head = await headOf(accountId, bagId, tx)
    if (seenSeq !== undefined && seenSeq !== head.seq) {
      throw new ServiceError("conflict", "The bag has a newer version")
    }
    const made = await make(tx, head)
    let answer: Answer
    let bytes = 0
    if ("version" in made) {
      const { maxAccountBytes } = await limitsFor(accountId, tx)
      const isOver =
        maxAccountBytes !== null &&
        (await storedBytes(accountId, tx)) >
          maxAccountBytes * (made.needsRoom ? 1 : HARD_STOP)
      if (isOver && !made.freesRoom) throw storageFull()
      const windows = [
        ...(machineId ? MOST_VERSIONS : MOST_WEB_VERSIONS),
        ...(made.version.kind === "agent" ? MOST_AGENT_VERSIONS : []),
        ...(isOver ? MOST_VERSIONS_OVER : []),
      ].map(({ name, ...window }) => ({
        ...window,
        key: `${name}:${accountId}`,
      }))
      await limitAll(windows, tx)
      const { version, leftOut } = made
      answer = await append(tx, { accountId, machineId }, bagId, head, version)
      if (leftOut) answer.leftOut = leftOut
      bytes = sizeOf(version.manifest) + sizeOf(answer.conflicts)
      const { origins = head.origins } = version
      if (Object.keys(origins).length > 0) bytes += sizeOf(origins)
    } else {
      const { seq, id, tag } = head
      answer = { seq, tag, versionId: id, created: false, ...made }
    }
    bytes += sizeOf(answer)
    const stored = { answer, requestHash, storedBytes: bytes }
    await tx.insert(bagChange).values({ accountId, bagId, changeId, ...stored })
    if (machineId) await markActive(tx, accountId, machineId)
    return answer
  })
  if (answer.created) await notifyBag(bagId)
  return answer
}

/** The bytes of a value as JSON, which is about what it takes when stored. */
function sizeOf(value: unknown) {
  return Buffer.byteLength(JSON.stringify(value))
}

async function append(
  tx: Transaction,
  { accountId, machineId }: Author,
  bagId: string,
  head: Head,
  { conflicts = [], origins = head.origins, ...version }: NewVersion
): Promise<Answer> {
  const { manifest, packs } = version
  assertFits(manifest)
  const seq = head.seq + 1
  const tag = await manifestTag(manifest, packs)
  const [row] = await tx
    .insert(bagVersion)
    .values({
      ...version,
      accountId,
      bagId,
      machineId,
      seq,
      parentSeq: head.seq || null,
      tag,
      conflicts,
      origins: originsIn(manifest, origins),
    })
    .returning({ id: bagVersion.id })
  await tx
    .update(bag)
    .set({ headSeq: seq })
    .where(and(eq(bag.accountId, accountId), eq(bag.id, bagId)))
  return { seq, tag, versionId: row?.id, created: true, conflicts }
}

/** The origins of the skills that the bag holds itself. */
function originsIn(manifest: Manifest, origins: SkillOrigins): SkillOrigins {
  return Object.fromEntries(
    Object.entries(origins).filter(([name]) => holdsSkill(manifest, name))
  )
}

function holdsSkill(manifest: Manifest, name: string) {
  const entry = entryAt(manifest, `skills/${name}/SKILL.md`)
  return entry !== undefined && !isTombstone(entry)
}

/** The bag's names are free text, such as "constructor". */
const entryOf = (origins: SkillOrigins, name: string) =>
  Object.hasOwn(origins, name) ? origins[name] : undefined

/** Refuses a manifest that cannot be written to every disk, or is too much. */
function assertFits(manifest: Manifest) {
  // A marker is not written, so a pack's file can get another letter case. What
  // a pack brings is left out where it collides, and never stops a push.
  const files = Object.entries(manifest).flatMap(([path, entry]) =>
    isTombstone(entry) ? [] : [{ path, size: entry.size }]
  )
  const collisions = findPathCollisions(files.map(({ path }) => path))
  if (collisions.length > 0) {
    const message = "Some paths cannot be written to the same disk"
    throw new ServiceError("path_collision", message, { collisions })
  }
  const { maxFileBytes, maxBagFiles, maxBagBytes } = DEFAULT_LIMITS
  const sizes = files.map(({ size }) => size)
  if (sizes.some((size) => size > maxFileBytes)) throw tooLarge()
  if (sizes.length > maxBagFiles) {
    const message = `A bag holds at most ${maxBagFiles} files`
    throw new ServiceError("validation", message, { maxBagFiles })
  }
  if (sizes.reduce((sum, size) => sum + size, 0) > maxBagBytes) {
    const message = `A bag holds at most ${maxBagBytes} bytes`
    throw new ServiceError("validation", message, { maxBagBytes })
  }
}

export function tooLarge() {
  const { maxFileBytes } = DEFAULT_LIMITS
  const message = `A file holds at most ${maxFileBytes} bytes`
  return new ServiceError("too_large", message, { maxFileBytes })
}

async function versionOf(
  tx: Database,
  accountId: string,
  bagId: string,
  seq: number,
  condition?: SQL
) {
  const [row] = await tx
    .select({
      tag: bagVersion.tag,
      manifest: bagVersion.manifest,
      packs: bagVersion.packs,
      conflicts: bagVersion.conflicts,
      origins: bagVersion.origins,
    })
    .from(bagVersion)
    .where(
      and(
        eq(bagVersion.accountId, accountId),
        eq(bagVersion.bagId, bagId),
        eq(bagVersion.seq, seq),
        condition
      )
    )
  return row
}

/** Holds the blobs of these hashes and answers their sizes, or refuses. */
async function needBlobs(tx: Transaction, accountId: string, hashes: string[]) {
  const wanted = [...new Set(hashes)]
  const sizes = await stampBlobs(accountId, wanted, tx)
  const missing = wanted.filter((hash) => !sizes.has(hash))
  if (missing.length > 0) {
    const message = "Some files have not been uploaded"
    throw new ServiceError("missing_blobs", message, { missing })
  }
  return sizes
}

/** The changes with the size of the stored blob, whatever the client claims. */
async function withStoredSizes(
  tx: Transaction,
  accountId: string,
  changes: Change[]
): Promise<Change[]> {
  const hashes = changes.flatMap((c) => (c.op === "put" ? [c.sha256] : []))
  const sizes = await needBlobs(tx, accountId, hashes)
  return changes.map((c) =>
    c.op === "put" ? { ...c, size: sizes.get(c.sha256) ?? c.size } : c
  )
}

/**
 * Refuses MCP servers with a credential written out, which the contract's rules
 * replace by a placeholder, and plugins that are not from a public place. An
 * upload does not say what its content is for, and a short password looks like
 * nothing on its own. Fields that these rules do not know are no reason: a
 * later tool may have written them.
 */
async function refuseContents(
  tx: Transaction,
  accountId: string,
  changes: Change[]
) {
  const read = changes.flatMap((c) => {
    const kind = c.op === "put" ? parseBagPath(c.path)?.kind : undefined
    return c.op === "put" && (kind === "mcp" || kind === "plugin")
      ? [{ kind, path: c.path, sha256: c.sha256 }]
      : []
  })
  if (read.length === 0) return
  const rows = await tx
    .select({ sha256: blob.sha256, bytes: blob.bytes })
    .from(blob)
    .where(
      and(
        eq(blob.accountId, accountId),
        inArray(
          blob.sha256,
          read.map(({ sha256 }) => sha256)
        )
      )
    )
  const contents = new Map(rows.map((row) => [row.sha256, row.bytes]))
  const pathsWith = (
    kind: (typeof read)[number]["kind"],
    isWrong: (bytes: Uint8Array, path: string) => boolean
  ) =>
    read.flatMap((each) => {
      const bytes = contents.get(each.sha256)
      const isOne = each.kind === kind && bytes && isWrong(bytes, each.path)
      return isOne ? [each.path] : []
    })
  const literal = pathsWith("mcp", holdsCredential)
  if (literal.length > 0) {
    const message = "An MCP server holds a credential, not a placeholder"
    throw new ServiceError("secret_detected", message, { paths: literal })
  }
  const hidden = pathsWith("plugin", hasPrivateSource)
  if (hidden.length > 0) {
    const message = "A plugin does not come from a public address"
    throw new ServiceError("secret_detected", message, { paths: hidden })
  }
  if (pathsWith("plugin", (...file) => !isPluginFile(...file)).length > 0) {
    const message = "A plugin is not in the form of a bag"
    throw new ServiceError("validation", message)
  }
}

function hasPrivateSource(bytes: Uint8Array) {
  const { data } = z.object({ source: z.unknown() }).safeParse(jsonIn(bytes))
  return data !== undefined && !PluginSource.safeParse(data.source).success
}

/** Under another name, one plugin could be in the bag twice. */
function isPluginFile(bytes: Uint8Array, path: string) {
  const { data } = Plugin.safeParse(jsonIn(bytes))
  return data !== undefined && pluginPath(data) === path
}

function jsonIn(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    return undefined
  }
}

function holdsCredential(bytes: Uint8Array) {
  const { data } = McpServer.safeParse(jsonIn(bytes))
  return data !== undefined && withoutCredentials(data) !== null
}

function contentsOf(manifest: Manifest) {
  return Object.values(manifest).flatMap((entry) =>
    isTombstone(entry) ? [] : [entry.sha256]
  )
}

function entryAt(manifest: Manifest, path: string) {
  return Object.hasOwn(manifest, path) ? manifest[path] : undefined
}

/** The change that makes `entry` the bag's own; `null` means it has none. */
function changeTo(path: string, entry: FileEntry | Tombstone | null): Change {
  if (!entry) return { path, op: "reset" }
  if (isTombstone(entry)) return { path, op: "delete" }
  return { path, op: "put", ...entry }
}
