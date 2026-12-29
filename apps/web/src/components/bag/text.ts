import type { BagChange } from "@/server/functions/bag"
import type { VersionAuthor, VersionSummary } from "@/server/services/bagView"

export function plural(count: number, one: string) {
  return `${count.toLocaleString("en")} ${count === 1 ? one : `${one}s`}`
}

/** "A, B, and C" */
export const listNames = (names: string[]) =>
  new Intl.ListFormat("en").format(names)

export function authorName(author: VersionAuthor) {
  if (author.type === "machine") return author.name
  return author.type === "website" ? "Website" : "A removed machine"
}

export function kindText({
  kind,
  restoredSeq,
}: Pick<VersionSummary, "kind" | "restoredSeq">) {
  if (kind === "undo") {
    return restoredSeq ? `Restored version ${restoredSeq}` : "Restored a file"
  }
  if (kind === "pack") return "Packs changed"
  if (kind === "agent") return "Skill updated by your agent"
  return kind === "web" ? "Edited on the website" : "Synced"
}

export function sizeText(bytes: number) {
  if (bytes < 1024) return plural(bytes, "byte")
  const kilobytes = bytes / 1024
  return kilobytes < 1024
    ? `${kilobytes.toFixed(kilobytes < 10 ? 1 : 0)} KB`
    : `${(kilobytes / 1024).toFixed(1)} MB`
}

/** The ending of a file's name, which also names its language. */
export function extensionOf(path: string) {
  return /[^/.][^/]*\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? ""
}

export function typeText(path: string) {
  const extension = extensionOf(path)
  return extension ? `${extension.toUpperCase()} file` : "File without a type"
}

const CHANGED = "The bag changed just now. Look at it again, then repeat."

const REFUSED: Record<string, string> = {
  conflict: CHANGED,
  forbidden_plan: "Your plan has no room for this bag, so it is read-only.",
  missing_blobs: "Some of its files are no longer stored.",
  moved: CHANGED,
  name_taken: "The bag has a skill of this name, its own or a pack's.",
  not_found: "That version is no longer in your history.",
  nothing_to_undo: "There is no earlier version to go back to.",
  path_collision:
    "Another file has this name with other capital letters, and some computers cannot hold both.",
  rate_limited: "Too many changes in the last hour. Try again later.",
  secret_detected:
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a placeholder of the bag
    "It looks like it holds a secret, and secrets stay on your machines. In an MCP server or a hook write ${NAME} in its place, and set the variable NAME on each machine.",
  too_large: "A file holds at most 512 KB.",
  skill_changed:
    "The skill changed since you looked at it. Look at it again, then repeat.",
  storage_full:
    "Your account has no room left. Delete files or old bags to make room.",
}

const PACK_REFUSED: Record<string, string> = {
  forbidden_plan: "This pack is part of Pro.",
  not_found: "This pack or this release is not there any more.",
}

const SKILL_REFUSED: Record<string, string> = {
  address:
    "This is not the address of a public repository on github.com, or of a folder in one.",
  no_skill: "There is no SKILL.md in this folder, so it is not a skill.",
  busy: "Too many repositories are being read just now. Try again in a minute.",
  not_found: "GitHub has no such public repository, branch or commit.",
  rate_limited: "Too many addresses in the last hour. Try again later.",
  switched_off: "This server does not read skills from GitHub.",
  too_large: "The repository is too large to read.",
  too_slow: "GitHub took too long to answer. Try again.",
  unavailable: "GitHub did not answer as it should. Try again.",
}

/** Why the skill at an address cannot be read. */
export const skillRefusalText = (reason: string) =>
  SKILL_REFUSED[reason] ?? "This skill cannot be added."

/** Why a change to the bag was refused. `message` is the server's own text. */
export function refusalText(
  reason: string,
  change?: BagChange["do"],
  message?: string
) {
  if (message) return message
  if (change === "add-pack" || change === "remove-pack") {
    const text = PACK_REFUSED[reason]
    if (text) return text
  }
  if (change === "add-skill-from-address" && SKILL_REFUSED[reason]) {
    return SKILL_REFUSED[reason]
  }
  return REFUSED[reason] ?? "It does not fit with the bag as it is."
}
