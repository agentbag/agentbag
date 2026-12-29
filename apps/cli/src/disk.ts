import { createHash, randomBytes } from "node:crypto"
import type { Stats } from "node:fs"
import * as fs from "node:fs/promises"
import { basename, dirname, join, resolve, sep } from "node:path"

export function sha256(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex")
}

const TEMPORARY = /^\.agentbag-[0-9a-f]+\.tmp$/

function codeOf(error: unknown): string | undefined {
  return error instanceof Error && "code" in error
    ? String(error.code)
    : undefined
}

function isMissing(error: unknown): boolean {
  return codeOf(error) === "ENOENT" || codeOf(error) === "ENOTDIR"
}

/** What is at a path, without following a link. `null` when nothing is. */
export async function lookAt(path: string): Promise<Stats | null> {
  try {
    return await fs.lstat(path)
  } catch (error) {
    if (isMissing(error)) return null
    throw error
  }
}

export async function isFolder(path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isDirectory()
  } catch {
    return false
  }
}

/** Tells a folder from another one that was made later at the same path. */
export async function identityOf(path: string): Promise<string | null> {
  try {
    const stats = await fs.stat(path, { bigint: true })
    return stats.isDirectory() ? String(stats.ino) : null
  } catch {
    return null
  }
}

export async function readIfThere(path: string): Promise<Buffer | null> {
  try {
    return await fs.readFile(path)
  } catch (error) {
    if (isMissing(error)) return null
    throw error
  }
}

export type DiskFile = {
  bytes: Uint8Array
  sha256: string
  mtimeMs: number
  /** `undefined` where the system has no executable bit. */
  exec: boolean | undefined
}

export type Tree = {
  files: Map<string, DiskFile>
  /**
   * Paths that say nothing about being there or not, with the reason. The path
   * of the root itself is "".
   */
  skipped: Map<string, string>
}

/**
 * Reads the files under a folder. Links are never followed. `accept` decides on
 * a name relative to the folder before it is looked at: a text is the reason to
 * skip it, `null` leaves it out without a word.
 */
export async function readTree(
  root: string,
  options: {
    platform: NodeJS.Platform
    maxFileBytes: number
    accept: (
      path: string,
      kind: "folder" | "file" | "link"
    ) => true | string | null
  }
): Promise<Tree> {
  const tree: Tree = { files: new Map(), skipped: new Map() }
  const visit = async (folder: string, prefix: string): Promise<void> => {
    let names: string[]
    try {
      names = await fs.readdir(folder)
    } catch {
      tree.skipped.set(prefix.slice(0, -1), "cannot be read")
      return
    }
    for (const name of names.sort()) {
      if (TEMPORARY.test(name)) continue
      const path = prefix + name.normalize("NFC")
      const full = join(folder, name)
      try {
        const stats = await fs.lstat(full)
        const isLink = stats.isSymbolicLink()
        const kind = stats.isDirectory() ? "folder" : isLink ? "link" : "file"
        const verdict = options.accept(path, kind)
        if (verdict === null) continue
        if (isLink) tree.skipped.set(path, "is a link")
        else if (verdict !== true) tree.skipped.set(path, verdict)
        else if (stats.isDirectory()) await visit(full, `${path}/`)
        else if (!stats.isFile()) tree.skipped.set(path, "is not a file")
        else if (stats.size > options.maxFileBytes)
          tree.skipped.set(path, "is too large")
        else {
          const bytes = await fs.readFile(full)
          tree.files.set(path, {
            bytes,
            sha256: sha256(bytes),
            mtimeMs: stats.mtimeMs,
            exec:
              options.platform === "win32"
                ? undefined
                : (stats.mode & 0o100) !== 0,
          })
        }
      } catch {
        // Gone or locked since the listing: it says nothing either way.
        tree.skipped.set(path, "cannot be read")
      }
    }
  }
  await visit(root, "")
  return tree
}

/** Why a file was not written or removed, in words for the user. */
export class Refused extends Error {}

/**
 * The full path of `relative` under `base`, after checking that no folder on
 * the way is a link and that the parent really is inside `base`.
 */
async function locate(
  base: string,
  relative: string,
  create: boolean
): Promise<string | null> {
  const segments = relative.split("/")
  const target = resolve(base, ...segments)
  if (!target.startsWith(resolve(base) + sep))
    throw new Refused("is outside the agent's folder")
  let folder = base
  for (const segment of segments.slice(0, -1)) {
    const next = join(folder, segment)
    const stats = await lookAt(next)
    if (!stats) {
      if (!create) return null
      await fs.mkdir(next, { recursive: true })
    } else if (stats.isSymbolicLink()) throw new Refused("its folder is a link")
    else if (!stats.isDirectory())
      throw new Refused("a file is in the place of its folder")
    else if (!(await hasExactName(folder, segment)))
      throw new Refused("its folder is written in other upper and lower case")
    folder = next
  }
  const realBase = await fs.realpath(base)
  const realFolder = await fs.realpath(folder)
  if (
    realFolder !== realBase &&
    !realFolder.startsWith(withSeparator(realBase))
  )
    throw new Refused("is outside the agent's folder")
  return target
}

function withSeparator(path: string): string {
  return path.endsWith(sep) ? path : path + sep
}

/** Some systems find "Readme.md" when asked for "README.md". */
async function hasExactName(folder: string, name: string): Promise<boolean> {
  const names = await fs.readdir(folder)
  return names.some((other) => other.normalize("NFC") === name)
}

/** Puts a file in place in one step: a reader sees the old or the new one. */
export async function writeInside(
  base: string,
  relative: string,
  bytes: Uint8Array,
  options: {
    exec?: boolean | undefined
    /** The permissions of a file that nobody else may read. */
    isPrivate?: boolean
    /** Last look before the change. Throws to stop it. */
    check?: (target: string) => Promise<void>
  } = {}
): Promise<void> {
  await fs.mkdir(base, { recursive: true })
  const target = await locate(base, relative, true)
  if (!target) throw new Refused("has no folder")
  const old = await lookAt(target)
  if (old?.isSymbolicLink()) throw new Refused("is a link")
  if (old && !old.isFile()) throw new Refused("is not a file")
  if (old && !(await hasExactName(dirname(target), basename(relative))))
    throw new Refused("exists in other upper and lower case")
  let mode = old ? old.mode & 0o777 : options.isPrivate ? 0o600 : 0o644
  if (options.exec === true) mode |= (mode & 0o444) >> 2
  if (options.exec === false) mode &= ~0o111

  const temporary = join(
    dirname(target),
    `.agentbag-${randomBytes(8).toString("hex")}.tmp`
  )
  try {
    const file = await fs.open(temporary, "wx", mode)
    try {
      await file.writeFile(bytes)
      await file.chmod(mode)
      await file.sync()
    } finally {
      await file.close()
    }
    await options.check?.(target)
    await persistently(() => fs.rename(temporary, target))
  } catch (error) {
    await fs.rm(temporary, { force: true })
    throw error
  }
}

/** On Windows a scanner or an editor may hold a file for a moment. */
async function persistently(action: () => Promise<void>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await action()
    } catch (error) {
      const isBusy = ["EPERM", "EACCES", "EBUSY"].includes(codeOf(error) ?? "")
      if (!isBusy || attempt === 8) throw error
      await new Promise((done) => setTimeout(done, attempt * 20))
    }
  }
}

/** Removes a file, then the folders this leaves empty, up to `keep`. */
export async function removeInside(
  base: string,
  relative: string,
  keep: string,
  /** Last look before the file goes. Throws to stop it. */
  check?: (target: string) => Promise<void>
): Promise<void> {
  const target = await locate(base, relative, false)
  const stats = target && (await lookAt(target))
  if (!target || !stats) return
  if (!stats.isFile()) throw new Refused("is not a file")
  await check?.(target)
  await persistently(() => fs.unlink(target))
  const stop = resolve(base, ...keep.split("/"))
  for (
    let folder = dirname(target);
    folder.startsWith(stop + sep);
    folder = dirname(folder)
  )
    try {
      await fs.rmdir(folder)
    } catch {
      return
    }
}
