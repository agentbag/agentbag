import { Refused } from "./disk.ts"

/*
 * Edits a JSON file in place: only the bytes of the changed property change.
 * The text is checked with JSON.parse first, so the reader below may assume
 * that it is valid. Some agents allow comments and a comma after the last
 * value. Both are read as spaces and stay in the file.
 */

type Member = { key: string; start: number; end: number; value: Node }
type Node = {
  start: number
  end: number
  members?: Member[]
  items?: Node[]
}

export type JsonPath = (string | number)[]
export type JsonObject = Record<string, unknown>

export function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** The value of a file, or `undefined` when it is not valid JSON. */
export function parseJson(text: string): unknown {
  const body = text.replace(/^\ufeff/, "")
  if (body.trim() === "") return {}
  try {
    return JSON.parse(bare(body))
  } catch {
    return undefined
  }
}

const STRING_OR_COMMENT = /"(?:[^"\\]|\\.)*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g

/** The comments of a file, in order. */
export function commentsOf(text: string): string[] {
  const parts = text.match(STRING_OR_COMMENT) ?? []
  return parts.filter((part) => !part.startsWith('"'))
}

/** The text with spaces for comments, at the same length. */
function withoutComments(text: string): string {
  return text.replace(STRING_OR_COMMENT, (part) =>
    part.startsWith('"') ? part : part.replace(/[^\r\n]/g, " ")
  )
}

/** Also with spaces for last commas. */
function bare(text: string): string {
  if (!/\/[/*]|,\s*[}\]]/.test(text)) return text
  return withoutComments(text).replace(
    /"(?:[^"\\]|\\.)*"|,(?=\s*[}\]])/g,
    (part) => (part === "," ? " " : part)
  )
}

export function valueAt(value: unknown, path: JsonPath): unknown {
  let current = value
  for (const step of path) {
    if (Array.isArray(current) && typeof step === "number")
      current = current[step]
    else if (isObject(current) && Object.hasOwn(current, step))
      current = current[step]
    else return undefined
  }
  return current
}

/**
 * Sets the value at a path, or removes it when the value is `undefined`.
 * Objects on the way are made. An index equal to a list's length appends.
 */
export function editJson(text: string, path: JsonPath, value: unknown): string {
  const source = /^\ufeff?\s*$/.test(text) ? `${text}{}\n` : text
  const root = read(bare(source))
  const unit = /\n([ \t]+)\S/.exec(source)?.[1] ?? "  "
  const eol = source.includes("\r\n") ? "\r\n" : "\n"
  const isMultiLine = /\n[ \t]*\S/.test(source) || path.length === 0

  let node = root
  let depth = 0
  while (depth < path.length - 1 && fits(node, path[depth])) {
    const next = childOf(node, path[depth])
    if (!next) break
    node = next
    depth++
  }
  const step = path[depth]
  if (!fits(node, step)) {
    if (value === undefined) return source
    throw new Refused("has settings in an unknown form")
  }
  const child = childOf(node, step)
  const missing = path.slice(depth + 1)
  if (value === undefined)
    return child && missing.length === 0
      ? remove(source, node, child, step)
      : source

  const nested = missing.reduceRight<unknown>(
    (inner, key) => (typeof key === "number" ? [inner] : { [key]: inner }),
    value
  )
  const isEmptyFile = source.trim().replace(/^\ufeff/, "") === "{}"
  const breaks = isMultiLine || isEmptyFile
  const write = (indent: string) => {
    const json = JSON.stringify(nested, null, breaks ? unit : undefined)
    return json.replaceAll("\n", eol + indent)
  }
  if (child) {
    const indent = indentAt(source, child.start)
    return (
      source.slice(0, child.start) + write(indent) + source.slice(child.end)
    )
  }

  const siblings = node.members ?? node.items ?? []
  const label = (indent: string) =>
    node.members ? `${JSON.stringify(step)}: ${write(indent)}` : write(indent)
  const last = siblings.at(-1)
  if (last) {
    const before = source.slice(0, last.start)
    const ownLine = /\n([ \t]*)$/.exec(before)?.[1]
    const gap = ownLine === undefined ? " " : eol + ownLine
    const indent = ownLine ?? indentAt(source, last.start)
    // After the last value may come a comma, and a comment on it.
    const comma = /^\s*,/.exec(withoutComments(source).slice(last.end))?.[0]
    const from = last.end + (comma ?? "").length
    const note = /^[ \t]*(?:\/\/[^\r\n]*|\/\*[\s\S]*?\*\/)/
    const at =
      from +
      (ownLine === undefined
        ? 0
        : (note.exec(source.slice(from))?.[0] ?? "").length)
    const head = `${source.slice(0, last.end)}${comma ? source.slice(last.end, from) : ","}`
    return `${head}${source.slice(from, at)}${gap}${label(indent)}${comma ? "," : ""}${source.slice(at)}`
  }
  const outer = indentAt(source, node.start)
  const inner = outer + unit
  // Only a comment can be in an empty list.
  const comment = source.slice(node.start + 1, node.end - 1)
  if (comment.trim() !== "")
    return `${source.slice(0, node.start + 1)}${breaks ? eol + inner : ""}${label(inner)}${source.slice(node.start + 1)}`
  const body = breaks ? eol + inner + label(inner) + eol + outer : label(outer)
  return source.slice(0, node.start + 1) + body + source.slice(node.end - 1)
}

function fits(node: Node, step: string | number | undefined): boolean {
  return (typeof step === "number" ? node.items : node.members) !== undefined
}

function childOf(node: Node, step: string | number | undefined) {
  return typeof step === "number"
    ? node.items?.[step]
    : node.members?.findLast(({ key }) => key === step)?.value
}

/** Takes out a member and its comma. Every comment stays. */
function remove(
  text: string,
  parent: Node,
  child: Node,
  step: string | number | undefined
): string {
  const siblings: { start: number; end: number }[] =
    parent.members ?? parent.items ?? []
  const index = parent.members
    ? parent.members.findLastIndex(({ key }) => key === step)
    : (parent.items ?? []).indexOf(child)
  const own = siblings[index] ?? child
  const code = withoutComments(text)
  const following = /^\s*,/.exec(code.slice(own.end))?.[0]
  const preceding = /,\s*$/.exec(code.slice(0, own.start))
  let head = text.slice(0, own.start)
  let tail = text.slice(own.end)
  if (following)
    tail = tail.slice(0, following.length - 1) + tail.slice(following.length)
  else if (preceding)
    head = head.slice(0, preceding.index) + head.slice(preceding.index + 1)

  const line = /\r?\n[ \t]*$/.exec(head)
  const isLineEmpty = /^[ \t]*(?:\r?\n|$)/.test(tail)
  if (line && isLineEmpty) head = head.slice(0, line.index)
  if (line) tail = tail.replace(/^[ \t]+/, "")
  else head = head.replace(/[ \t]+$/, "")

  const open = parent.start + 1
  const close = head.length + tail.length - (text.length - parent.end + 1)
  const result = head + tail
  return result.slice(open, close).trim() === ""
    ? result.slice(0, open) + result.slice(close)
    : result
}

function indentAt(text: string, index: number): string {
  const lineStart = text.lastIndexOf("\n", index - 1) + 1
  return /^[ \t]*/.exec(text.slice(lineStart, index))?.[0] ?? ""
}

function read(text: string): Node {
  let at = text.startsWith("\ufeff") ? 1 : 0
  const skip = () => {
    while (/\s/.test(text.charAt(at))) at++
  }
  const readString = (): string => {
    const start = at++
    while (text[at] !== '"') at += text[at] === "\\" ? 2 : 1
    return JSON.parse(text.slice(start, ++at))
  }
  const readNode = (): Node => {
    skip()
    const start = at
    const open = text[at]
    if (open === "{" || open === "[") {
      at++
      const members: Member[] = []
      const items: Node[] = []
      for (;;) {
        skip()
        if (text[at] === ",") {
          at++
          continue
        }
        if (text[at] === "}" || text[at] === "]" || at >= text.length) break
        if (open === "[") {
          items.push(readNode())
          continue
        }
        const memberStart = at
        const key = readString()
        skip()
        at++
        const value = readNode()
        members.push({ key, start: memberStart, end: value.end, value })
      }
      at++
      return open === "{"
        ? { start, end: at, members }
        : { start, end: at, items }
    }
    if (open === '"') readString()
    else while (at < text.length && !/[\s,}\]]/.test(text.charAt(at))) at++
    return { start, end: at }
  }
  return readNode()
}
