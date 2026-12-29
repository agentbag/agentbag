import { CLI_NAME, DEFAULT_LIMITS } from "@agentbag/contract"
import { headersSignedByEnvironment } from "../bot-signature.ts"
import { checkFolder, type RepositoryFolder } from "./address.ts"
import {
  type ArchiveEntry,
  ArchiveError,
  type ArchiveLimits,
  readArchive,
} from "./archive.ts"

/** The only host that is ever asked. It is never taken from an input. */
const HOST = "https://codeload.github.com"
const MOST_SECONDS = 25

/**
 * Whether this server may ask GitHub. The catalogue's publisher asks this too,
 * and runs without the server's settings: a word nobody knows is a no.
 */
export const mayAskGitHub = () =>
  ["", "on"].includes(process.env.SKILLS_FROM_GITHUB ?? "")

/** For an address that a user gives. */
const LIMITS: ArchiveLimits = {
  maxArchiveBytes: 50 * 1024 * 1024,
  maxUnpackedBytes: 300 * 1024 * 1024,
  maxEntries: 60_000,
  maxFileBytes: DEFAULT_LIMITS.maxFileBytes,
  maxKeptBytes: 8 * 1024 * 1024,
  maxKeptFiles: 500,
}

export type GitHubProblem =
  | "not_found"
  | "too_large"
  | "too_slow"
  | "unavailable"
  /** By the owner of this server. */
  | "switched_off"

export class GitHubError extends Error {
  readonly reason: GitHubProblem

  constructor(reason: GitHubProblem) {
    super(`The repository was not read: ${reason}`)
    this.name = "GitHubError"
    this.reason = reason
  }
}

/**
 * Reads files of a public repository on GitHub, all from one commit, which the
 * answer names. Nothing but its archive is requested, without a login, and no
 * redirect is followed.
 */
export async function readRepository(
  folder: RepositoryFolder,
  wants: (path: string) => boolean,
  limits: Partial<ArchiveLimits> = {},
  seconds = MOST_SECONDS
): Promise<{ commit: string; entries: ArchiveEntry[] }> {
  if (!mayAskGitHub()) throw new GitHubError("switched_off")
  const checked = checkFolder(folder)
  if (!checked) throw new GitHubError("not_found")
  const { owner, repo, ref } = checked
  try {
    const address = `${HOST}/${owner}/${repo}/tar.gz/${ref ?? "HEAD"}`
    const response = await fetch(address, {
      redirect: "manual",
      signal: AbortSignal.timeout(seconds * 1000),
      headers: {
        "user-agent": CLI_NAME,
        ...headersSignedByEnvironment(new URL(address)),
      },
    })
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel()
      const isMissing = response.status === 404
      throw new GitHubError(isMissing ? "not_found" : "unavailable")
    }
    const all = { ...LIMITS, ...limits }
    const { commit, entries } = await readArchive(response.body, all, wants)
    if (!commit) throw new GitHubError("unavailable")
    return { commit, entries }
  } catch (error) {
    if (error instanceof GitHubError) throw error
    if (error instanceof ArchiveError && error.reason === "too_large") {
      throw new GitHubError("too_large")
    }
    const isSlow = error instanceof Error && error.name === "TimeoutError"
    throw new GitHubError(isSlow ? "too_slow" : "unavailable")
  }
}
