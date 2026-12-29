// No imports: the script that fills the skill catalogue runs without a build.

/** The longest description that the agents read. */
export const MAX_DESCRIPTION = 1024

/** The block between the two lines of dashes at the start of a `SKILL.md`. */
export function frontMatter(text: string): string | null {
  const [, matter] =
    /^\ufeff?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text) ?? []
  return matter ?? null
}

/**
 * A text in the front matter of a `SKILL.md`: on one line, quoted, or on the
 * indented lines below it.
 */
function readField(text: string, field: "name" | "description") {
  const [, first = "", more = ""] =
    new RegExp(
      `^${field}:[ \\t]*(.*)((?:\\r?\\n(?:[ \\t]+.*|(?=\\r?\\n)))*)`,
      "m"
    ).exec(frontMatter(text) ?? "") ?? []
  const oneLine = (value: string) => value.replace(/\s+/g, " ").trim()
  const isBlock = /^[>|][+-]?\d?[+-]?$/.test(first.trim())
  const value = isBlock ? oneLine(more) : unquote(oneLine(`${first} ${more}`))
  return value || null
}

export const skillName = (text: string) => readField(text, "name")
export const skillDescription = (text: string) => readField(text, "description")

function unquote(value: string) {
  if (/^'.*'$/.test(value)) return value.slice(1, -1).replaceAll("''", "'")
  if (!/^".*"$/.test(value)) return value.replace(/ #.*$/, "")
  try {
    const parsed: unknown = JSON.parse(value)
    if (typeof parsed === "string") return parsed
  } catch {
    // Not quoted as JSON does it.
  }
  return value.slice(1, -1)
}
