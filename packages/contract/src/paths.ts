import { z } from "zod"
import { sha256Hex } from "./hash.ts"
import { MAX_PATH_LENGTH } from "./limits.ts"

/** The name of a skill, an MCP file, a hook file, a pack or a memory project. */
export const ItemName = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
export type ItemName = z.infer<typeof ItemName>

// \p{Cc} is every control character, \p{Cs} half of a surrogate pair.
const FORBIDDEN = /[<>:"|?*\\\p{Cc}\p{Cs}]/u
const RESERVED =
  /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i

/** The longest name that common file systems take, in UTF-8 bytes. */
const MAX_SEGMENT_BYTES = 255
/** "GIT~1" is another name for ".git" on a Windows drive with short names. */
const SHORT_NAME = /^[^.]{1,6}~\d+(?:\.[^.]{1,3})?$/u

/**
 * Whether a path can be written under a folder on every system without leaving
 * it. It says nothing about whether we know what the path is for: that is
 * `parseBagPath`.
 */
export function isSafePath(path: string): boolean {
  return (
    path.length <= MAX_PATH_LENGTH &&
    path === path.normalize("NFC") &&
    !FORBIDDEN.test(path) &&
    path.split("/").every(isSafeSegment)
  )
}

// A segment that ends in a dot covers "." and "..".
function isSafeSegment(segment: string): boolean {
  return (
    segment !== "" &&
    !/[. ]$/.test(segment) &&
    !RESERVED.test(segment) &&
    !SHORT_NAME.test(segment) &&
    new TextEncoder().encode(segment).length <= MAX_SEGMENT_BYTES
  )
}

export const SafePath = z.string().refine(isSafePath, {
  error: "Not a safe relative path",
})
export type SafePath = z.infer<typeof SafePath>

export type BagPathKind =
  | "skill"
  | "instructions"
  | "pack-instructions"
  | "mcp"
  | "hook"
  | "hook-script"
  | "memory"
  | "plugin"

export type BagPath = { kind: BagPathKind; name: string; rest: string }

/**
 * What a path is in the bag layout. `null` means this tool does not know it:
 * skip it, never treat it as an error or a delete. An unsafe path is `null`
 * too, so check `isSafePath` first where the difference matters.
 */
export function parseBagPath(path: string): BagPath | null {
  if (!isSafePath(path)) return null
  const [root, second = "", ...others] = path.split("/")
  const rest = others.join("/")

  if (root === "skills" && rest) return item("skill", second, rest)
  if (root === "memory" && rest) return item("memory", second, rest)
  if (root === "hooks" && second === "scripts" && rest)
    return item("hook-script", second, rest)
  if (root === "instructions" && second === "packs" && others.length === 1)
    return fileItem("pack-instructions", rest, ".md")
  if (rest) return null
  if (root === "instructions") return fileItem("instructions", second, ".md")
  if (root === "mcp") return fileItem("mcp", second, ".json")
  if (root === "hooks") return fileItem("hook", second, ".json")
  if (root === "plugins") return fileItem("plugin", second, ".json")
  return null
}

function item(kind: BagPathKind, name: string, rest: string): BagPath | null {
  return ItemName.safeParse(name).success ? { kind, name, rest } : null
}

function fileItem(
  kind: BagPathKind,
  file: string,
  extension: string
): BagPath | null {
  return file.endsWith(extension)
    ? item(kind, file.slice(0, -extension.length), "")
    : null
}

const IGNORED_SEGMENT =
  /^(?:\.git|node_modules|\.env.*|.*\.pem|id_(?:rsa|dsa|ecdsa|ed25519|xmss)(?:[._-].*)?|\.ds_store|thumbs\.db)$/i

/** Files that are never synced, whichever folder of the bag they are in. */
export function isIgnoredPath(path: string): boolean {
  return path.split("/").some((segment) => IGNORED_SEGMENT.test(segment))
}

/** Known values of a collision's `kind`. */
export const PATH_COLLISION_KINDS = ["case", "file-and-folder"] as const

/**
 * Paths that cannot all be written to one disk. `case`: a file or folder name
 * that differs only in case, so that some systems see one name where others see
 * two. `file-and-folder`: one path is a file and also a folder of the others.
 */
export type PathCollision = {
  kind: (typeof PATH_COLLISION_KINDS)[number]
  paths: string[]
}

type PathNode = {
  /** The ways the name is written here. */
  spellings: Set<string>
  files: string[]
  children: Map<string, PathNode>
}

/**
 * The collisions in a set of paths, each with all the paths it concerns. A path
 * is in one group at most, that of the outermost name that collides.
 */
export function findPathCollisions(paths: string[]): PathCollision[] {
  const newNode = (): PathNode => ({
    spellings: new Set(),
    files: [],
    children: new Map(),
  })
  const root = newNode()
  const order = new Map<string, number>()
  for (const path of paths) {
    if (order.has(path)) continue
    order.set(path, order.size)
    let node = root
    for (const segment of path.normalize("NFC").split("/")) {
      const key = foldCase(segment)
      let child = node.children.get(key)
      if (!child) {
        child = newNode()
        node.children.set(key, child)
      }
      child.spellings.add(segment)
      node = child
    }
    node.files.push(path)
  }

  const collisions: PathCollision[] = []
  const visit = (node: PathNode) => {
    const isBoth = node.files.length > 0 && node.children.size > 0
    if (isBoth || node.spellings.size > 1) {
      collisions.push({
        kind: isBoth ? "file-and-folder" : "case",
        paths: pathsUnder(node).sort(
          (a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0)
        ),
      })
      return
    }
    for (const child of node.children.values()) visit(child)
  }
  visit(root)
  return collisions
}

function pathsUnder(node: PathNode): string[] {
  return [
    ...node.files,
    ...Array.from(node.children.values()).flatMap(pathsUnder),
  ]
}

// Character by character, as file systems do: a whole word would give a Greek
// sigma at its end another form. It does not depend on the system's language.
function foldCase(name: string): string {
  return Array.from(name, (char) => char.toLowerCase()).join("")
}

const HASH_LENGTH = 16

/**
 * The name of a repository's memory folder: its remote as a readable slug and a
 * short hash. The SSH and HTTPS forms of a remote give the same key, and a
 * login in the address is dropped. `null` when the text is not a remote address.
 */
export async function projectKey(remoteUrl: string): Promise<string | null> {
  const remote = normalizeRemote(remoteUrl.trim())
  if (remote === null) return null
  const slug = remote
    .replace(/[^a-z0-9]+/g, "-")
    .slice(-(64 - HASH_LENGTH - 1))
    .replace(/^-|-$/g, "")
  const hash = await sha256Hex(remote)
  return `${slug || "project"}-${hash.slice(0, HASH_LENGTH)}`
}

/** `host/owner/repository` in lower case. */
function normalizeRemote(remote: string): string | null {
  const address =
    /^(?:https?|ssh|git):\/\/(?:[^/@]*@)?([^/:@\s]+)(?::\d*)?\/(\S+)$/i.exec(
      remote
    ) ??
    // The short SSH form, "git@host:owner/repository". One letter is a drive.
    /^(?:[^/@:\s]+@)?([^/:@\s\\]{2,}):(?!\/\/)(\S+)$/.exec(remote)
  const [, host, path] = address ?? []
  if (!host || !path) return null
  const segments = path
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .toLowerCase()
    .split("/")
    .filter((segment) => segment !== "")
  if (segments.length === 0) return null
  return oneAddress(host.toLowerCase(), segments).join("/")
}

/** Other names that the same service answers to over SSH. */
const SSH_HOSTS = new Map([
  ["ssh.github.com", "github.com"],
  ["altssh.gitlab.com", "gitlab.com"],
  ["altssh.bitbucket.org", "bitbucket.org"],
])
const AZURE = "dev.azure.com"

/** Gives the HTTPS and SSH addresses of a repository the same form. */
function oneAddress(host: string, segments: string[]): string[] {
  const cloud = SSH_HOSTS.get(host) ?? host
  if (/^(?:github\.com|gitlab\.com|bitbucket\.org)$/.test(cloud))
    return [cloud, ...segments]

  // Azure over SSH: "v3/<organisation>/<project>/<repository>".
  if (host === `ssh.${AZURE}` || host === "vs-ssh.visualstudio.com")
    return [AZURE, ...(segments[0] === "v3" ? segments.slice(1) : segments)]
  const [, organisation] = /^([^.]+)\.visualstudio\.com$/.exec(host) ?? []
  if (host === AZURE || organisation) {
    const [first = "", ...others] = organisation
      ? [organisation, ...segments.filter((s) => s !== "defaultcollection")]
      : segments
    const marker = others.indexOf("_git")
    if (marker < 0) return [AZURE, first, ...others]
    const repository = others.slice(marker + 1)
    // The project is left out when the repository has its name.
    const project = marker > 0 ? others.slice(0, marker) : repository
    return [AZURE, first, ...project, ...repository]
  }

  // Bitbucket Server has "scm" before the project over HTTPS only.
  const isScm = segments[0] === "scm" && segments.length === 3
  return [host, ...(isScm ? segments.slice(1) : segments)]
}
