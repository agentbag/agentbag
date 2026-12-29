import { isSafePath } from "@agentbag/contract"

/** A folder in a public repository on GitHub. */
export type RepositoryFolder = {
  owner: string
  repo: string
  /** A branch, a tag or a commit. `null` is the repository's main branch. */
  ref: string | null
  /** Empty for the repository itself. */
  path: string
}

const OWNER = /^[a-z0-9](?:-?[a-z0-9]){0,38}$/i
const REPO = /^(?!\.{1,2}$)[\w.-]{1,100}$/
/** Without a slash: nobody can tell where such a ref ends and the path starts. */
const REF = /^[\w][\w.+-]{0,199}$/
const MAX_ADDRESS = 1_000

/**
 * What the address of a page on github.com names, in parts that were each
 * checked. The address itself is never requested. `null` for any other text.
 */
export function parseGitHubAddress(text: string): RepositoryFolder | null {
  const address = text.trim()
  // A URL parser reads "\" as "/" and leaves out line breaks.
  if (address.length > MAX_ADDRESS || /[\\\s\p{Cc}]/u.test(address)) return null
  const url = URL.parse(
    /^[a-z][a-z0-9+.-]*:/i.test(address) ? address : `https://${address}`
  )
  if (
    url?.protocol !== "https:" ||
    !/^(?:www\.)?github\.com$/.test(url.hostname) ||
    url.port ||
    url.username ||
    url.password
  ) {
    return null
  }

  const parts = url.pathname.split("/").filter((part) => part !== "")
  let decoded: string[]
  try {
    decoded = parts.map(decodeURIComponent)
  } catch {
    return null
  }
  if (decoded.some((part) => part.includes("/"))) return null
  const [owner = "", name = "", page, ref, ...folders] = decoded
  const repo = name.replace(/\.git$/, "")
  if (page === "blob" && folders.at(-1) === "SKILL.md") folders.pop()
  else if (page !== undefined && page !== "tree") return null
  if (page !== undefined && ref === undefined) return null
  return checkFolder({ owner, repo, ref: ref ?? null, path: folders.join("/") })
}

/** The same rules for parts that come back from a browser. */
export function checkFolder(folder: RepositoryFolder): RepositoryFolder | null {
  const { owner, repo, ref, path } = folder
  const isGood =
    OWNER.test(owner) &&
    REPO.test(repo) &&
    (ref === null || (REF.test(ref) && !ref.includes(".."))) &&
    (path === "" || isSafePath(path))
  return isGood ? folder : null
}
