import { randomUUID } from "node:crypto"
import {
  type Change,
  isTombstone,
  type Manifest,
  manifestTag,
  parseBagPath,
} from "@agentbag/contract"
import { asc, eq, inArray } from "drizzle-orm"
import { db } from "../db"
import {
  catalogBlob,
  catalogSkill,
  packBlob,
  type SkillOrigin,
} from "../db/schema"
import { settings } from "../settings"
import { parseGitHubAddress } from "../skills/address"
import { checkSkill } from "../skills/check"
import { isLegalFile, skillIn } from "../skills/collect"
import {
  GitHubError,
  type GitHubProblem,
  readRepository,
} from "../skills/github"
import { type ItemFile, shortText } from "./bagContents"
import * as bags from "./bags"
import { contentOf, type FileView, groupsOf, patchOf, viewOf } from "./bagView"
import * as blobs from "./blobs"
import {
  latestManifests,
  catalogue as packCatalogue,
  releasesOf,
} from "./packs"
import { limit } from "./rateLimits"
import { type Author, push } from "./versions"

/*
 * Skills that somebody else wrote. The catalogue is read from our database: no
 * source of it is ever asked while the server runs. Only `readAddress` and
 * `addFromAddress` fetch something, from GitHub's archive host alone.
 */

/** Addresses that one account reads in an hour. Adding one reads it again. */
const MOST_ADDRESSES = 30
const HOUR = 60 * 60
/** A repository with more skills is one to look at on GitHub. */
const MOST_CHOICES = 100
const MOST_PROBLEMS = 20
/** Each takes memory and time from every other page. */
const MOST_AT_ONCE = 3
/** The accounts that a repository is being read for. */
const reading = new Set<string>()

export type SkillRefusalReason =
  /** The bag has a skill of this name, its own or a pack's. */
  | "name_taken"
  /** It is not what the person looked at any more. */
  | "skill_changed"
  | "rate_limited"
  /** Too many repositories are being read at this moment. */
  | "busy"
  | GitHubProblem

/** Why a skill was not added. For the website only. */
export class SkillRefusal extends Error {
  readonly reason: SkillRefusalReason

  constructor(reason: SkillRefusalReason) {
    super(`The skill was not added: ${reason}`)
    this.name = "SkillRefusal"
    this.reason = reason
  }
}

/**
 * `added`: this skill is in the bag. `update`: it is, and the catalogue has other
 * files for it. `taken`: the bag has another skill of this name.
 */
export type CatalogueState = "new" | "added" | "update" | "taken"

/** `slug` picks a bag; without one, or with an unknown one, it is the oldest. */
export async function screen(accountId: string, slug?: string) {
  const all = await bags.list(accountId)
  const shown = all.find((each) => each.slug === slug) ?? all[0]
  if (!shown) return null
  const [head, { files }, rows, packs, latest] = await Promise.all([
    bags.headOf(accountId, shown.id),
    bags.resolve(accountId, shown.id),
    db
      .select({
        id: catalogSkill.id,
        repository: catalogSkill.repository,
        path: catalogSkill.path,
        commit: catalogSkill.commit,
        author: catalogSkill.author,
        licence: catalogSkill.licence,
        category: catalogSkill.category,
        name: catalogSkill.name,
        description: catalogSkill.description,
        manifest: catalogSkill.manifest,
        scripts: catalogSkill.scripts,
      })
      .from(catalogSkill)
      .orderBy(asc(catalogSkill.name), asc(catalogSkill.repository)),
    packCatalogue(accountId),
    latestManifests(),
  ])
  const names = skillNames(Object.keys(files))
  const releases = await releasesOf(accountId, head.packs)

  return {
    bags: all.map(({ id, name, slug }) => ({ id, name, slug })),
    bag: {
      id: shown.id,
      name: shown.name,
      slug: shown.slug,
      readOnly: shown.readOnly,
    },
    /** Whether a skill can be added from an address. */
    canReadGitHub: settings.skillsFromGitHub,
    seq: head.seq,
    /** All that an agent chooses from, also those of the packs. */
    skillCount: names.size,
    skills: await Promise.all(
      rows.map(async ({ manifest, scripts, description, ...row }) => ({
        ...row,
        description: shortText(description),
        scripts: scripts.length,
        files: Object.keys(manifest).length,
        state: await stateOf(
          { ...row, manifest },
          names,
          entryOf(head.origins, row.name)
        ),
      }))
    ),
    packs: await Promise.all(
      packs.map(async ({ slug, name, summary, tier, canAdd }) => {
        const held = releases.find((each) => each.slug === slug)
        const manifest = held?.manifest ?? latest.get(slug) ?? {}
        return {
          slug,
          name,
          summary,
          tier,
          inBag: held !== undefined,
          /** Whether its files are shown. The names always are. */
          canRead: canAdd || held !== undefined,
          skills: await packSkills(accountId, manifest),
        }
      })
    ),
  }
}

export type SkillScreen = NonNullable<Awaited<ReturnType<typeof screen>>>
export type CatalogueEntry = SkillScreen["skills"][number]
export type PackSkills = SkillScreen["packs"][number]

function skillNames(paths: string[]) {
  return new Set(
    paths.flatMap((path) => {
      const place = parseBagPath(path)
      return place?.kind === "skill" ? [place.name] : []
    })
  )
}

/** The bag's names are free text, such as "constructor". */
function entryOf<T>(record: Record<string, T>, name: string) {
  return Object.hasOwn(record, name) ? record[name] : undefined
}

async function stateOf(
  row: { name: string; repository: string; path: string; manifest: Manifest },
  names: ReadonlySet<string>,
  origin: SkillOrigin | undefined
): Promise<CatalogueState> {
  if (!names.has(row.name)) return "new"
  const isCopy =
    origin?.from === "catalogue" &&
    origin.repository === row.repository &&
    origin.path === row.path
  if (!isCopy) return "taken"
  return (await manifestTag(row.manifest)) === origin.tag ? "added" : "update"
}

async function packSkills(accountId: string, manifest: Manifest) {
  const files = Object.entries(manifest).flatMap(([path, entry]) =>
    isTombstone(entry) || parseBagPath(path)?.kind !== "skill"
      ? []
      : [{ path, ...entry, state: "pack" as const, pack: null }]
  )
  const [group] = await groupsOf(accountId, files)
  return (group?.items ?? []).map(({ title, description }) => ({
    name: title,
    description: description && shortText(description),
  }))
}

// What a skill holds, before it is added

/** A file as the sheet's tree takes it. */
function shownFiles(manifest: Manifest): ItemFile[] {
  return Object.entries(manifest)
    .flatMap(([path, entry]) => {
      const place = parseBagPath(path)
      if (isTombstone(entry) || !place) return []
      const { sha256, size } = entry
      const about = { state: "own" as const, pack: null }
      return [{ path, name: place.rest, sha256, size, ...about }]
    })
    .sort((a, b) => (a.name < b.name ? -1 : 1))
}

async function catalogueRow(id: string) {
  const [row] = await db
    .select()
    .from(catalogSkill)
    .where(eq(catalogSkill.id, id))
  return row ?? null
}

/** `null` when the catalogue does not hold it any more. */
export async function catalogueSkill(id: string) {
  const row = await catalogueRow(id)
  if (!row) return null
  return {
    commit: row.commit,
    scripts: row.scripts,
    files: shownFiles(row.manifest),
  }
}

export async function catalogueFile(
  id: string,
  name: string
): Promise<FileView> {
  const row = await catalogueRow(id)
  const file = row && shownFiles(row.manifest).find((f) => f.name === name)
  if (!file) return { status: "gone" }
  const [stored] = await db
    .select({ bytes: catalogBlob.bytes })
    .from(catalogBlob)
    .where(eq(catalogBlob.sha256, file.sha256))
  return stored ? viewOf(stored.bytes) : { status: "gone" }
}

/** A skill of one of our packs, looked at for a bag of the account. */
type PackSkillChoice = { bagId: string; slug: string; name: string }

/**
 * The files of the release that the bag holds, or of the latest one. `null` when
 * the pack is part of Pro, the account is not on it and the bag does not hold
 * the pack: its files are what Pro sells.
 */
async function packSkillFiles(
  accountId: string,
  { bagId, slug, name }: PackSkillChoice
) {
  const [{ packs }, all] = await Promise.all([
    bags.headOf(accountId, bagId),
    packCatalogue(accountId),
  ])
  const ref = packs.find((each) => each.slug === slug)
  const [held] = ref ? await releasesOf(accountId, [ref]) : []
  const isLocked = all.some((each) => each.slug === slug && !each.canAdd)
  if (!held && isLocked) return null
  const manifest = held?.manifest ?? (await latestManifests()).get(slug) ?? {}
  return shownFiles(manifest).filter(({ path }) =>
    path.startsWith(`skills/${name}/`)
  )
}

/** The files of a pack's skill, by name and hash, for who may read them. */
export async function packSkill(accountId: string, choice: PackSkillChoice) {
  const files = await packSkillFiles(accountId, choice)
  if (!files) return { status: "locked" } as const
  if (files.length === 0) return { status: "gone" } as const
  return { status: "open", files } as const
}

export async function packSkillFile(
  accountId: string,
  { file: name, ...choice }: PackSkillChoice & { file: string }
): Promise<FileView> {
  const files = await packSkillFiles(accountId, choice)
  const file = files?.find((each) => each.name === name)
  if (!file) return { status: "gone" }
  const [stored] = await db
    .select({ bytes: packBlob.bytes })
    .from(packBlob)
    .where(eq(packBlob.sha256, file.sha256))
  return stored ? viewOf(stored.bytes) : { status: "gone" }
}

// Adding

/** Which skill of the catalogue, at the commit that the person looked at. */
type CatalogueChoice = { id: string; commit: string }

export async function addFromCatalogue(
  author: Author,
  bagId: string,
  { id, commit }: CatalogueChoice,
  seenSeq: number
) {
  const row = await catalogueRow(id)
  if (row?.commit !== commit) throw new SkillRefusal("skill_changed")
  return add(author, bagId, await fromCatalogue(row), seenSeq)
}

type NewSkill = {
  name: string
  manifest: Manifest
  contents: ReadonlyMap<string, Uint8Array>
  origin: SkillOrigin
}

async function fromCatalogue(
  row: NonNullable<Awaited<ReturnType<typeof catalogueRow>>>
): Promise<NewSkill> {
  const { name, manifest, repository, path, commit, licence } = row
  const hashes = shownFiles(manifest).map(({ sha256 }) => sha256)
  const stored = await db
    .select({ sha256: catalogBlob.sha256, bytes: catalogBlob.bytes })
    .from(catalogBlob)
    .where(inArray(catalogBlob.sha256, hashes))
  const tag = await manifestTag(manifest)
  return {
    name,
    manifest,
    contents: new Map(stored.map(({ sha256, bytes }) => [sha256, bytes])),
    origin: { from: "catalogue", repository, path, commit, licence, tag },
  }
}

async function add(
  author: Author,
  bagId: string,
  skill: NewSkill,
  seenSeq: number
) {
  const { files } = await bags.resolve(author.accountId, bagId)
  if (skillNames(Object.keys(files)).has(skill.name)) {
    throw new SkillRefusal("name_taken")
  }
  const message = `Added the skill ${skill.name} from ${skill.origin.repository}`
  return write(author, bagId, skill, message, seenSeq)
}

/** Makes the bag's own files of a skill those of `skill`, and no others. */
async function write(
  author: Author,
  bagId: string,
  { name, manifest, contents, origin }: NewSkill,
  message: string,
  seenSeq: number
) {
  const { accountId } = author
  const missing = await blobs.missing(accountId, bagId, [...contents.keys()])
  for (const sha256 of missing) {
    const bytes = contents.get(sha256)
    if (bytes) await blobs.store(author, bagId, sha256, bytes)
  }
  const head = await bags.headOf(accountId, bagId)
  const changes: Change[] = [
    ...Object.entries(manifest).flatMap(([path, entry]): Change[] =>
      isTombstone(entry) ? [] : [{ path, op: "put", ...entry }]
    ),
    ...ownFiles(head.manifest, name)
      .filter((path) => !Object.hasOwn(manifest, path))
      .map((path): Change => ({ path, op: "delete" })),
  ]
  const request = { changeId: randomUUID(), baseSeq: seenSeq, changes, message }
  const origins = { [name]: origin }
  return push(author, bagId, request, seenSeq, { origins })
}

function ownFiles(manifest: Manifest, skill: string) {
  return Object.keys(manifest).filter((path) =>
    path.startsWith(`skills/${skill}/`)
  )
}

// Updates

/** The catalogue's newer files for a skill that was copied from it. */
async function newerOf(accountId: string, bagId: string, name: string) {
  const head = await bags.headOf(accountId, bagId)
  const origin = entryOf(head.origins, name)
  if (origin?.from !== "catalogue") return null
  const rows = await db
    .select()
    .from(catalogSkill)
    .where(eq(catalogSkill.repository, origin.repository))
  const row = rows.find((each) => each.path === origin.path)
  if (row?.name !== name) return null
  if ((await manifestTag(row.manifest)) === origin.tag) return null
  return { head, origin, row }
}

/**
 * What an update would do to the skill as it is in the bag now, with the user's
 * own edits. `null` when there is none to offer.
 */
export async function updateOf(accountId: string, bagId: string, name: string) {
  const newer = await newerOf(accountId, bagId, name)
  if (!newer) return null
  const { head, origin, row } = newer
  const mine = Object.fromEntries(
    ownFiles(head.manifest, name).flatMap((path) => {
      const entry = head.manifest[path]
      return entry && !isTombstone(entry) ? [[path, entry]] : []
    })
  )
  const { contents } = await fromCatalogue(row)
  const paths = [
    ...new Set([...Object.keys(mine), ...Object.keys(row.manifest)]),
  ].sort()
  const files = await Promise.all(
    paths.map(async (path) => {
      const before = mine[path]
      const after = row.manifest[path]
      const now = after && !isTombstone(after) ? after : undefined
      if (before?.sha256 === now?.sha256) return []
      const [old, next] = [
        before && (await contentOf(accountId, before.sha256)),
        now && contents.get(now.sha256),
      ]
      const status = !before ? "added" : now ? "changed" : "removed"
      const change = changeBetween(path, old, next)
      const shown = path.slice(`skills/${name}/`.length)
      return [{ path: shown, status: status as FileStatus, change }]
    })
  )
  return {
    commit: row.commit,
    licence: row.licence,
    fromCommit: origin.commit,
    changedByYou: (await manifestTag(mine)) !== origin.tag,
    files: files.flat(),
  }
}

type FileStatus = "added" | "changed" | "removed"
export type SkillUpdate = NonNullable<Awaited<ReturnType<typeof updateOf>>>

/** `undefined` where that side has no file, `null` where it is not stored. */
function changeBetween(
  path: string,
  before: Uint8Array | null | undefined,
  after: Uint8Array | null | undefined
) {
  if (before === null || after === null) return { status: "gone" as const }
  const [old, now] = [before, after].map((bytes) =>
    bytes ? viewOf(bytes) : ({ status: "text", text: "", cut: false } as const)
  )
  if (old?.status !== "text" || now?.status !== "text") {
    return {
      status: "binary" as const,
      before: before?.length ?? null,
      after: after?.length ?? null,
    }
  }
  const patch = patchOf(path, old.text, now.text)
  return { status: "text" as const, patch, cut: old.cut || now.cut }
}

export async function updateFromCatalogue(
  author: Author,
  bagId: string,
  { name, commit }: { name: string; commit: string },
  seenSeq: number
) {
  const newer = await newerOf(author.accountId, bagId, name)
  if (newer?.row.commit !== commit) throw new SkillRefusal("skill_changed")
  const skill = await fromCatalogue(newer.row)
  const message = `Updated the skill ${name} from ${skill.origin.repository}`
  return write(author, bagId, skill, message, seenSeq)
}

// From the address of a repository

/** A skill in a repository, exactly as a person looked at it. */
export type AddressChoice = {
  repository: string
  path: string
  commit: string
  /** The `manifestTag` of its files. */
  tag: string
}

type Folder = NonNullable<ReturnType<typeof parseGitHubAddress>>

/** One at a time for an account, and few for all of them. */
async function readFolder(accountId: string, folder: Folder) {
  if (reading.has(accountId) || reading.size >= MOST_AT_ONCE) {
    throw new SkillRefusal("busy")
  }
  reading.add(accountId)
  try {
    return await readNow(accountId, folder)
  } finally {
    reading.delete(accountId)
  }
}

async function readNow(accountId: string, folder: Folder) {
  const { allowed } = await limit(
    `skill-addresses:${accountId}`,
    MOST_ADDRESSES,
    HOUR
  )
  if (!allowed) throw new SkillRefusal("rate_limited")
  const start = folder.path && `${folder.path}/`
  const others = new Set<string>()
  try {
    const { commit, entries } = await readRepository(folder, (path) => {
      if (/(?:^|\/)SKILL\.md$/.test(path) && path.startsWith(start)) {
        others.add(path.slice(0, -"/SKILL.md".length))
      }
      if (isLegalFile(path)) return true
      // The whole of a repository only when it is a skill itself.
      return start ? path.startsWith(start) : isPartOfRoot(path)
    })
    return { commit, entries, others: [...others].sort() }
  } catch (error) {
    if (error instanceof GitHubError) throw new SkillRefusal(error.reason)
    throw error
  }
}

/** Not what a repository holds for its own sake. */
const isPartOfRoot = (path: string) =>
  !/^(?:\.git(?:hub|ignore|attributes)?|\.editorconfig)(?:\/|$)/.test(path)

export type AddressAnswer =
  | { status: "found"; skill: AddressSkill }
  /** The folder is no skill and has some in it. */
  | { status: "choose"; addresses: { path: string; address: string }[] }
  | { status: "problems"; problems: string[] }
  | {
      status: "refused"
      reason: SkillRefusalReason | "address" | "no_skill"
    }

export type AddressSkill = AddressChoice & {
  name: string
  description: string
  licence: string | null
  /**
   * The address names a commit. GitHub also answers with commits of copies that
   * other people made of the repository, under the name of the original.
   */
  byCommit: boolean
  scripts: string[]
  files: (ItemFile & { view: FileView })[]
}

/** Reads the skill at an address, to be looked at. Nothing is stored. */
export async function readAddress(
  accountId: string,
  address: string
): Promise<AddressAnswer> {
  const folder = parseGitHubAddress(address)
  if (!folder) return { status: "refused", reason: "address" }
  const { owner, repo, ref, path } = folder
  const repository = `${owner}/${repo}`
  try {
    const { commit, entries, others } = await readFolder(accountId, folder)
    const { files, licence } = skillIn(entries, path)
    if (!files.some((file) => file.path === "SKILL.md")) {
      if (others.length === 0) return { status: "refused", reason: "no_skill" }
      return {
        status: "choose",
        addresses: others.slice(0, MOST_CHOICES).map((path) => ({
          path,
          address: `https://github.com/${repository}/tree/${ref ?? "HEAD"}/${encodeURI(path)}`,
        })),
      }
    }
    const checked = checkSkill(files)
    if ("problems" in checked) {
      const problems = checked.problems.slice(0, MOST_PROBLEMS)
      return { status: "problems", problems }
    }
    const { name, description, manifest, contents, scripts } = checked.skill
    return {
      status: "found",
      skill: {
        repository,
        path,
        commit,
        tag: await manifestTag(manifest),
        name,
        description,
        licence,
        byCommit: ref !== null && /^[0-9a-f]{7,40}$/.test(ref),
        scripts,
        files: shownFiles(manifest).map((file) => {
          const bytes = contents.get(file.sha256)
          return { ...file, view: bytes ? viewOf(bytes) : { status: "gone" } }
        }),
      },
    }
  } catch (error) {
    if (!(error instanceof SkillRefusal)) throw error
    return { status: "refused", reason: error.reason }
  }
}

/**
 * Adds the skill that a person looked at. It is read again at that commit and
 * must have the same files: the browser is not trusted with them.
 */
export async function addFromAddress(
  author: Author,
  bagId: string,
  { repository, path, commit, tag }: AddressChoice,
  seenSeq: number
) {
  const [owner = "", repo = ""] = repository.split("/")
  const folder = { owner, repo, ref: commit, path }
  const found = await readFolder(author.accountId, folder)
  const { files, licence } = skillIn(found.entries, path)
  const checked = checkSkill(files)
  if (
    "problems" in checked ||
    found.commit !== commit ||
    (await manifestTag(checked.skill.manifest)) !== tag
  ) {
    throw new SkillRefusal("skill_changed")
  }
  const { name, manifest, contents } = checked.skill
  const from = "address" as const
  const origin = { from, repository, path, commit, licence, tag }
  return add(author, bagId, { name, manifest, contents, origin }, seenSeq)
}
