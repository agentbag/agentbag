import { CLI_NAME } from "./product.ts"

export const BLOCK_START = `<!-- ${CLI_NAME}:start -->`
export const BLOCK_END = `<!-- ${CLI_NAME}:end -->`

/** `path` is the bag file that the text belongs to. */
export type Section = { path: string; text: string }

type Block = { before: string; sections: Section[]; after: string }

// A marker counts only on a line of its own, so that text may talk about it.
// The first line of a file may start with a byte-order mark.
const BLOCK_MARKER = new RegExp(
  `(?<=^\\ufeff?)<!-- ${CLI_NAME}:(start|end) -->(?=[ \\t]*\\r?$)`,
  "gm"
)
const FILE_MARKER = new RegExp(
  `^<!-- ${CLI_NAME}:file (.+) -->[ \\t]*(\\r?)\\n`,
  "gm"
)
const MARKER_IN_TEXT = new RegExp(`<!-- (\\\\*${CLI_NAME}:)`, "g")
const ESCAPED_MARKER = new RegExp(`<!-- \\\\(\\\\*${CLI_NAME}:)`, "g")

/** Orders the sections: packs as given, then shared, then the agent's own. */
export function renderBlock(sections: Section[]): string {
  const parts = [...sections]
    .sort((a, b) => rank(a.path) - rank(b.path))
    .map(({ path, text }) => {
      const escaped = text.replace(MARKER_IN_TEXT, "<!-- \\$1")
      return `<!-- ${CLI_NAME}:file ${path} -->\n${escaped}\n`
    })
  return `${BLOCK_START}\n${parts.join("")}${BLOCK_END}`
}

function rank(path: string): number {
  if (path.startsWith("instructions/packs/")) return 0
  return path === "instructions/shared.md" ? 1 : 2
}

/**
 * Finds the block in an agent's instructions file. Text that someone typed
 * inside the block above its first section belongs to no bag file, so it is
 * given back at the end of `before`.
 */
export function parseBlock(fileText: string): Block | null {
  let start = -1
  for (const marker of fileText.matchAll(BLOCK_MARKER)) {
    if (marker[1] === "start") {
      start = marker.index
    } else if (start >= 0) {
      const inside = fileText.slice(start + BLOCK_START.length, marker.index)
      const { stray, sections } = parseSections(inside)
      return {
        before: fileText.slice(0, start) + stray,
        sections,
        after: fileText.slice(marker.index + BLOCK_END.length),
      }
    }
  }
  return null
}

function parseSections(inside: string): { stray: string; sections: Section[] } {
  const markers = [...inside.matchAll(FILE_MARKER)]
  const stray = inside.slice(0, markers[0]?.index).replace(/^[ \t]*\r?\n/, "")
  const sections = markers.map((marker, i) => {
    const [line, path = "", carriageReturn] = marker
    const text = inside.slice(marker.index + line.length, markers[i + 1]?.index)
    // We write "\n", so "\r\n" means an editor converted the whole file.
    const original = carriageReturn ? text.replaceAll("\r\n", "\n") : text
    return {
      path,
      text: original.replace(/\n$/, "").replace(ESCAPED_MARKER, "<!-- $1"),
    }
  })
  return { stray: stray.trim() === "" ? "" : stray, sections }
}

/**
 * Puts the block where the old one was, or at the end of the file. Below a text
 * without a final newline the block has none either: that is how `removeBlock`
 * knows.
 */
export function replaceBlock(fileText: string, block: string): string {
  const old = parseBlock(fileText)
  if (old) return old.before + block + old.after
  if (fileText === "" || fileText === "\ufeff") return `${fileText}${block}\n`
  if (!fileText.endsWith("\n")) return `${fileText}\n\n${block}`
  return `${fileText}\n${block}\n`
}

/** Takes the block out, with the line ends that came with it. */
export function removeBlock(fileText: string): string {
  const old = parseBlock(fileText)
  if (!old) return fileText
  if (old.after === "" && /\n\r?\n$/.test(old.before))
    return old.before.replace(/(?:\r\n\r\n|\n\n)$/, "")
  return (
    old.before.replace(/(^|\n)\r?\n$/, "$1") +
    old.after.replace(/^[ \t]*\r?\n/, "")
  )
}
