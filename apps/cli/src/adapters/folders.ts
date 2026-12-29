import { readFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import {
  type Agent,
  fileEntry,
  ItemName,
  isIgnoredPath,
  isSafePath,
  parseBagPath,
} from "@agentbag/contract"
import {
  type DiskFile,
  identityOf,
  lookAt,
  Refused,
  readIfThere,
  readTree,
  removeInside,
  sha256,
  writeInside,
} from "../disk.ts"
import { messageOf } from "../io.ts"
import type { Note } from "../state.ts"
import type { Found, Operation, Outcome, Place, Scan, Source } from "./types.ts"

/** Files that the bag and the machine hold in the same form. */
class FolderSource implements Source {
  readonly id: string
  readonly agent: Agent | null
  readonly label: string
  /** The folder that a write may never leave. */
  readonly base: string
  /** The synced folder, relative to `base`. */
  readonly folder: string
  /** What its files start with in the bag. */
  readonly prefix: string
  readonly #place: Place

  constructor(
    place: Place,
    kind: "skills" | "scripts" | "memory",
    options: {
      agent: Agent | null
      label: string
      base: string
      folder: string
      prefix: string
    }
  ) {
    this.#place = place
    this.agent = options.agent
    this.label = options.label
    this.base = options.base
    this.folder = options.folder
    this.prefix = options.prefix
    this.id = `${kind}:${options.prefix}:${this.#root}`
  }

  get #root(): string {
    return join(this.base, ...this.folder.split("/"))
  }

  belongs(path: string): boolean {
    return path.startsWith(this.prefix)
  }

  takes(): boolean {
    return true
  }

  async scan(): Promise<Scan> {
    const { io, ledger, maxFileBytes } = this.#place
    const notes: Note[] = []
    const note = (path: string, why: string) =>
      notes.push({ kind: "skipped", what: `${this.label}/${path}`, why })
    const stats = await lookAt(this.#root)
    const isThere = stats?.isDirectory() === true
    if (stats?.isSymbolicLink())
      notes.push({ kind: "skipped", what: this.label, why: "is a link" })
    const found = new Map<string, Found>()
    if (!isThere)
      return { identity: null, isThere, found, isUnclear: () => false, notes }

    const isSkills = this.prefix === "skills/"
    const tree = await readTree(this.#root, {
      platform: io.platform,
      maxFileBytes,
      accept: (path, kind) => {
        if (isIgnoredPath(path)) return null
        if (isSkills && !path.includes("/")) {
          // A file next to the skills is not one of them.
          if (kind === "file") return null
          if (kind === "folder" && !ItemName.safeParse(path).success)
            return "needs a name of lower-case letters, digits and hyphens"
        }
        return isSafePath(this.prefix + path)
          ? true
          : "has a name that not every system allows"
      },
    })
    const why = tree.skipped.get("")
    if (why !== undefined) {
      // Nothing is known about any file, so none of them is changed or deleted.
      notes.push({ kind: "skipped", what: this.label, why })
      const identity = await identityOf(this.#root)
      return { identity, isThere: false, found, isUnclear: () => true, notes }
    }
    for (const [path, why] of tree.skipped) note(path, why)

    const items = Object.keys(ledger.sources[this.id]?.items ?? {})
    const skillOf = (path: string) => path.split("/")[1] ?? ""
    const knownSkills = new Set(items.map(skillOf))
    const unfinished = new Set<string>()
    for (const [path, file] of tree.files) {
      const full = this.prefix + path
      const skill = skillOf(full)
      if (
        isSkills &&
        !knownSkills.has(skill) &&
        !tree.files.has(`${skill}/SKILL.md`)
      ) {
        unfinished.add(skill)
        continue
      }
      found.set(full, this.#foundAt(full, file))
    }
    for (const skill of unfinished) note(skill, "has no SKILL.md")

    const unclear = [...tree.skipped.keys()].map((path) => this.prefix + path)
    return {
      identity: await identityOf(this.#root),
      isThere,
      found,
      isUnclear: (path) =>
        unclear.some((each) => path === each || path.startsWith(`${each}/`)),
      notes,
    }
  }

  #foundAt(path: string, file: DiskFile): Found {
    const { ledger } = this.#place
    // Windows has no executable bit, so the value that came last stays.
    const exec =
      file.exec ??
      ledger.sources[this.id]?.items[path]?.entry.exec ??
      ledger.files[path]?.entry.exec
    const entry = fileEntry({
      sha256: file.sha256,
      size: file.bytes.length,
      exec,
    })
    const { bytes, mtimeMs } = file
    return { path, entry, bytes, hash: hashOf(entry), mtimeMs }
  }

  async commit(operations: Operation[]): Promise<Map<string, Outcome>> {
    const outcomes = new Map<string, Outcome>()
    // "Readme.md" goes before "README.md" comes: to some systems they are one.
    const ordered = [...operations].sort(
      (a, b) => Number(a.next !== null) - Number(b.next !== null)
    )
    for (const operation of ordered)
      outcomes.set(operation.path, await this.#commitOne(operation))
    return outcomes
  }

  async #commitOne(operation: Operation): Promise<Outcome> {
    const { path, current, item, next, isOwn } = operation
    const relative = this.relative(path)
    const check = unchanged(current?.entry.sha256 ?? null)
    try {
      if (!isSafePath(path) || !parseBagPath(path))
        throw new Refused("is not a safe path")
      if (!next) {
        await removeInside(this.base, relative, this.folder, check)
        return { kind: "done", hash: "" }
      }
      // Something is there that the scan did not count: a link, for example.
      const target = join(this.base, ...relative.split("/"))
      if (!current && (await lookAt(target)))
        throw new Refused("something else is in its place")
      if (current && !item) await this.backUp(path, current.bytes)
      else if (current && isOwn) await this.#copy(path, current.bytes)
      await writeInside(this.base, relative, next.bytes, {
        exec: next.entry.exec === true,
        check,
      })
      return { kind: "done", hash: hashOf(next.entry) }
    } catch (error) {
      return { kind: "refused", why: messageOf(error) }
    }
  }

  /** Where a file of the bag is under `base`. */
  relative(path: string): string {
    return `${this.folder}/${path.slice(this.prefix.length)}`
  }

  /** Keeps a file for the user, and gives the name of the copy. */
  async #copy(path: string, bytes: Uint8Array): Promise<string> {
    const folder = `${sha256(this.id).slice(0, 16)}/${sha256(bytes).slice(0, 8)}`
    const name = `backup/files/${folder}/${path}`
    const { state } = this.#place
    await writeInside(state.folder, name, bytes, { isPrivate: true })
    return name
  }

  /** Keeps the user's own file, which `uninstall` puts back. */
  async backUp(path: string, bytes: Uint8Array): Promise<void> {
    const { state, ledger } = this.#place
    const name = await this.#copy(path, bytes)
    ledger.replaced[this.id] = { ...ledger.replaced[this.id], [path]: name }
    await state.saveLedger(ledger)
  }
}

/** Stops a change when the file is not the one that was looked at. */
function unchanged(expected: string | null) {
  return async (file: string): Promise<void> => {
    const now = (await lookAt(file)) ? sha256(await readFile(file)) : null
    if (now !== expected) throw new Refused("was changed just now")
  }
}

function hashOf({ sha256: hash, exec }: { sha256: string; exec?: true }) {
  return exec ? `${hash}:x` : hash
}

/** The skills in an agent's own folder. */
export function ownSkills(place: Place, agent: Agent): Source {
  return new FolderSource(place, "skills", {
    agent,
    label: join(place.home.agents[agent], "skills"),
    base: place.home.agents[agent],
    folder: "skills",
    prefix: "skills/",
  })
}

/** Nearly all agents read this folder, so they all have this source. */
export function sharedSkills(place: Place): Source {
  return new FolderSource(place, "skills", {
    agent: null,
    label: join(place.home.shared, "skills"),
    base: place.home.shared,
    folder: "skills",
    prefix: "skills/",
  })
}

export function hookScripts(place: Place): Source {
  return new FolderSource(place, "scripts", {
    agent: null,
    label: join(place.home.state, "hooks", "scripts"),
    base: place.home.state,
    folder: "hooks/scripts",
    prefix: "hooks/scripts/",
  })
}

export function claudeMemory(
  place: Place,
  project: { key: string; folder: string }
): Source {
  const folder = `projects/${project.folder}/memory`
  return new FolderSource(place, "memory", {
    agent: "claude",
    label: join(place.home.agents.claude, ...folder.split("/")),
    base: place.home.agents.claude,
    folder,
    prefix: `memory/${project.key}/`,
  })
}

/** A source of the ledger, also one whose folder is no longer in use. */
function sourceOf(place: Place, id: string): FolderSource | null {
  const [, kind, prefix = "", root = ""] =
    /^(skills|scripts|memory):([^:]*):(.+)$/s.exec(id) ?? []
  if (kind !== "skills" && kind !== "scripts" && kind !== "memory") return null
  const depth = { skills: 1, scripts: 2, memory: 3 }[kind]
  let base = root
  const names: string[] = []
  for (let i = 0; i < depth; i++) {
    names.unshift(basename(base))
    base = dirname(base)
  }
  const folder = names.join("/")
  return new FolderSource(place, kind, {
    agent: null,
    label: root,
    base,
    folder,
    prefix,
  })
}

/** Keeps the user's own files before another bag takes their place. */
export async function backUpOwn(place: Place, id: string): Promise<void> {
  const source = sourceOf(place, id)
  if (!source) return
  const items = place.ledger.sources[id]?.items ?? {}
  const { found } = await source.scan()
  for (const [path, item] of Object.entries(items)) {
    const current = found.get(path)
    // The oldest copy is the one from before the first setup.
    const old = place.ledger.replaced[id]?.[path]
    if (item.created || !current || (await place.state.hasBackup(old))) continue
    await source.backUp(path, current.bytes)
  }
}

/**
 * Takes back what we put into a folder: a file we made goes, one we replaced
 * gets its old content. Says which paths were left, and why.
 */
export async function takeBack(place: Place, id: string): Promise<string[]> {
  const source = sourceOf(place, id)
  if (!source) return []
  const items = place.ledger.sources[id]?.items ?? {}
  const replaced = place.ledger.replaced[id] ?? {}
  const { found, isUnclear } = await source.scan()
  const left: string[] = []
  for (const path of new Set([
    ...Object.keys(items),
    ...Object.keys(replaced),
  ])) {
    const item = items[path]
    const relative = source.relative(path)
    const target = join(source.base, ...relative.split("/"))
    const name = replaced[path]
    const backup = name
      ? await readIfThere(join(place.state.folder, ...name.split("/")))
      : null
    if (!item?.created && !backup) continue
    if (isUnclear(path)) {
      left.push(`${target}: cannot be read`)
      continue
    }
    const current = found.get(path)
    const isOurs = item !== undefined && current?.hash === item.hash
    if (backup && name) {
      const isFree = !item && !(await lookAt(target))
      const isBack = current && sha256(current.bytes) === sha256(backup)
      if (isOurs || isFree)
        await writeInside(source.base, relative, backup, {
          check: unchanged(current?.entry.sha256 ?? null),
        })
      if (isOurs || isFree || isBack) await place.state.dropBackup(name)
      else if (current) left.push(`${target}: ${EDITED}`)
    } else if (isOurs)
      await removeInside(
        source.base,
        relative,
        source.folder,
        unchanged(current?.entry.sha256 ?? null)
      )
    else if (current) left.push(`${target}: ${EDITED}`)
  }
  return left
}

const EDITED = "was edited since the last sync, so it stays"
