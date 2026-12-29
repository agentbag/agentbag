import { createHash } from "node:crypto"
import {
  DEFAULT_LIMITS,
  type FileEntry,
  findPathCollisions,
  ItemName,
  isIgnoredPath,
  isSafePath,
  type Manifest,
  scanForSecrets,
} from "@agentbag/contract"
import {
  frontMatter,
  MAX_DESCRIPTION,
  skillDescription,
  skillName,
} from "../../lib/front-matter.ts"
import type { ArchiveEntry } from "./archive.ts"

export const MAX_SKILL_FILES = 200
export const MAX_SKILL_BYTES = 2 * 1024 * 1024

const SCRIPT =
  /\.(?:sh|bash|zsh|fish|ps1|psm1|bat|cmd|py|rb|pl|php|lua|js|cjs|mjs|jsx|ts|cts|mts|tsx|go|rs|swift|applescript)$/i

/**
 * Characters that change what a reader sees and not what an agent reads: tags,
 * and those that turn the direction of the text.
 */
const HIDDEN = /[\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e007f}]/u

/** A skill of somebody else that passed the check. */
export type CheckedSkill = {
  /** The name in its `SKILL.md`, which is also its folder in a bag. */
  name: string
  description: string
  /** By their paths in a bag, `skills/<name>/...`. */
  manifest: Manifest
  /** By the hashes in the manifest. */
  contents: Map<string, Uint8Array>
  /** The files that a computer can run, by their paths in the skill. */
  scripts: string[]
}

/**
 * Checks a skill that somebody else wrote. The paths of `entries` are those in
 * its folder. A problem names the file and never repeats what is in it.
 */
export function checkSkill(
  entries: ArchiveEntry[]
): { skill: CheckedSkill } | { problems: string[] } {
  const about = entries.find(({ path }) => path === "SKILL.md")
  if (about?.kind !== "file") return { problems: ["SKILL.md is missing"] }
  const files = entries.map((entry) => ({ ...entry, ...checkEntry(entry) }))
  const text = new TextDecoder().decode(about.bytes)
  const name = skillName(text) ?? ""
  const description = skillDescription(text) ?? ""

  const problems = [
    ...files.flatMap(({ path, problems }) =>
      problems.map((problem) => `${path}: ${problem}`)
    ),
    ...checkSet(entries),
    ...checkAbout(text, name, description).map(
      (problem) => `SKILL.md: ${problem}`
    ),
  ]
  if (problems.length > 0) return { problems }

  const manifest: Manifest = {}
  const contents = new Map<string, Uint8Array>()
  for (const { path, entry, bytes } of files) {
    if (!entry || !bytes) throw new Error(`${path} was not read`)
    manifest[`skills/${name}/${path}`] = entry
    contents.set(entry.sha256, bytes)
  }
  const scripts = files
    .filter(({ path, entry }) => entry?.exec || SCRIPT.test(path))
    .map(({ path }) => path)
    .sort()
  return { skill: { name, description, manifest, contents, scripts } }
}

function checkEntry(entry: ArchiveEntry): {
  problems: string[]
  bytes?: Uint8Array
  entry?: FileEntry
} {
  const { path } = entry
  if (!isSafePath(path)) return { problems: ["is not a safe path"] }
  if (isIgnoredPath(path)) return { problems: ["is never synced"] }
  if (entry.kind === "link") return { problems: ["is a link"] }
  const { maxFileBytes } = DEFAULT_LIMITS
  if (entry.kind === "too-large" || entry.bytes.length > maxFileBytes) {
    return { problems: [`holds more than ${maxFileBytes} bytes`] }
  }
  const { bytes } = entry
  const text = textOf(bytes)
  if (text === null) return { problems: ["is not text"] }
  const problems = scanForSecrets(bytes).map(
    ({ rule, line }) => `looks like it holds a secret (${rule}, line ${line})`
  )
  const hidden = text.search(HIDDEN)
  if (hidden >= 0) {
    const line = text.slice(0, hidden).split("\n").length
    problems.push(`holds hidden characters (line ${line})`)
  }
  return { problems, bytes, entry: entryOf(bytes) }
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

/** What is wrong with the files together. */
function checkSet(entries: ArchiveEntry[]) {
  const problems = findPathCollisions(entries.map(({ path }) => path)).map(
    ({ paths }) => `${paths.join(", ")}: cannot be written to the same disk`
  )
  if (entries.length > MAX_SKILL_FILES) {
    problems.push(`The skill holds more than ${MAX_SKILL_FILES} files`)
  }
  const size = entries.reduce(
    (sum, entry) => sum + (entry.kind === "file" ? entry.bytes.length : 0),
    0
  )
  if (size > MAX_SKILL_BYTES) {
    problems.push(`The skill holds more than ${MAX_SKILL_BYTES} bytes`)
  }
  return problems
}

function checkAbout(text: string, name: string, description: string) {
  if (frontMatter(text) === null) return ["has no front matter"]
  const problems: string[] = []
  if (!ItemName.safeParse(name).success) {
    problems.push("has no name that a folder can have")
  }
  if (!description) problems.push("has no description")
  if (description.length > MAX_DESCRIPTION) {
    problems.push(`description is over ${MAX_DESCRIPTION} characters`)
  }
  return problems
}

function entryOf(bytes: Uint8Array): FileEntry {
  const sha256 = createHash("sha256").update(bytes).digest("hex")
  // Windows knows no executable bit, so the first line says it.
  const isProgram = bytes[0] === 0x23 && bytes[1] === 0x21
  const file = { sha256, size: bytes.length }
  return isProgram ? { ...file, exec: true } : file
}
