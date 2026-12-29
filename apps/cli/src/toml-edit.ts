/*
 * Edits one table of a TOML file in place and leaves every other byte alone.
 * `parse` checks the result: when anything else would change, nothing does.
 */
import { isDeepStrictEqual } from "node:util"
import { parse } from "smol-toml"
import { Refused } from "./disk.ts"
import { isObject, type JsonObject } from "./json-edit.ts"

export type TomlValue = string | string[] | Record<string, string>

type Statement = {
  kind: "table" | "pair"
  path: string[]
  start: number
  /** After the line end. */
  end: number
  valueStart: number
  valueEnd: number
}

/** The content of a file, or `undefined` when it is not valid TOML. */
export function parseToml(text: string): JsonObject | undefined {
  try {
    return parse(text.replace(/^\ufeff/, ""), {
      integersAsBigInt: "asNeeded",
    })
  } catch {
    return undefined
  }
}

/**
 * Sets keys of the table at `table`, which is made when it is missing. A key
 * whose value is `undefined` is removed.
 */
/** The comments of a file, in order. */
export function tomlCommentsOf(text: string): string[] {
  const parts =
    text.match(
      /"""(?:[^\\]|\\[\s\S])*?"""|'''[\s\S]*?'''|"(?:[^"\\\n]|\\.)*"|'[^'\n]*'|#[^\r\n]*/g
    ) ?? []
  return parts.filter((part) => part.startsWith("#"))
}

export function editTomlTable(
  text: string,
  table: string[],
  values: Record<string, TomlValue | undefined>
): string {
  let edited = text
  for (const [key, value] of Object.entries(values))
    edited = setValue(edited, [...table, key], value)
  const wanted = Object.entries(values)
  return checked(text, edited, table, (result) =>
    wanted.every(([key, value]) =>
      isDeepStrictEqual(
        isObject(result) ? plain(result[key]) : undefined,
        value
      )
    )
  )
}

export function removeTomlTable(text: string, table: string[]): string {
  return checked(
    text,
    removeUnder(text, table),
    table,
    (result) => result === undefined
  )
}

function plain(value: unknown): unknown {
  return isObject(value) ? { ...value } : value
}

function checked(
  before: string,
  after: string,
  table: string[],
  isWanted: (value: unknown) => boolean
): string {
  const old = parseToml(before)
  const now = parseToml(after)
  const refused = new Refused("is written in a way this tool cannot edit")
  if (!old || !now) throw refused
  const result = takeOut(now, table)
  takeOut(old, table)
  if (!isWanted(result) || !isDeepStrictEqual(old, now)) throw refused
  return after
}

/** Removes a table and the ones around it that this leaves empty. */
function takeOut(root: JsonObject, [key = "", ...rest]: string[]): unknown {
  const child = root[key]
  if (rest.length === 0) {
    delete root[key]
    return child
  }
  if (!isObject(child)) return undefined
  const taken = takeOut(child, rest)
  if (Object.keys(child).length === 0) delete root[key]
  return taken
}

function setValue(
  text: string,
  path: string[],
  value: TomlValue | undefined
): string {
  if (value === undefined) return removeUnder(text, path)
  const statements = scan(text)
  const pair = statements.find(
    (each) => each.kind === "pair" && isSame(each.path, path)
  )
  if (pair)
    return (
      text.slice(0, pair.valueStart) + write(value) + text.slice(pair.valueEnd)
    )
  if (typeof value === "object" && !Array.isArray(value)) {
    const old = new Set(
      statements
        .filter((each) => each.kind === "pair" && isUnder(each.path, path))
        .map((each) => each.path[path.length] ?? "")
    )
    const keys = Object.keys(value)
    if (keys.length === 0) return removeUnder(text, path)
    if (old.size === 0) text = removeUnder(text, path)
    for (const key of old)
      if (!Object.hasOwn(value, key)) text = removeUnder(text, [...path, key])
    for (const key of keys) text = setValue(text, [...path, key], value[key])
    return text
  }
  return insert(text, statements, path, write(value))
}

function insert(
  text: string,
  statements: Statement[],
  path: string[],
  value: string
): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n"
  const table = path.slice(0, -1)
  const line = `${writeKey(path.at(-1) ?? "")} = ${value}${eol}`
  const header = statements.findIndex(
    (each) => each.kind === "table" && isSame(each.path, table)
  )
  if (header < 0) {
    const gap = text === "" ? "" : text.endsWith("\n") ? eol : eol + eol
    return `${text}${gap}[${table.map(writeKey).join(".")}]${eol}${line}`
  }
  let last = statements[header]
  for (const each of statements.slice(header + 1)) {
    if (each.kind === "table") break
    last = each
  }
  const at = last?.end ?? text.length
  const gap = at > 0 && text[at - 1] !== "\n" ? eol : ""
  return text.slice(0, at) + gap + line + text.slice(at)
}

/** Removes every statement at a path or below it. */
function removeUnder(text: string, path: string[]): string {
  const ranges: { start: number; end: number }[] = []
  let isInside = false
  for (const each of scan(text)) {
    if (each.kind === "table") isInside = isUnder(each.path, path)
    if (!isInside && !isUnder(each.path, path)) continue
    const last = ranges.at(-1)
    // Comments between two statements of the table go with it.
    if (isInside && last && each.kind === "pair") last.end = each.end
    else ranges.push({ start: each.start, end: each.end })
  }
  let result = text
  for (const { start, end } of ranges.reverse()) {
    const blank = /^(?:[ \t]*\r?\n)*/.exec(result.slice(end))?.[0].length ?? 0
    const isTable = result[start] === "["
    result = result.slice(0, start) + result.slice(end + (isTable ? blank : 0))
  }
  return result
}

function isSame(a: string[], b: string[]): boolean {
  return a.length === b.length && isUnder(a, b)
}

function isUnder(path: string[], parent: string[]): boolean {
  return parent.every((key, i) => path[i] === key)
}

function write(value: TomlValue): string {
  if (typeof value === "string")
    return JSON.stringify(value).replaceAll("\x7f", "\\u007f")
  if (Array.isArray(value)) return `[${value.map(write).join(", ")}]`
  const pairs = Object.entries(value).map(
    ([key, text]) => `${writeKey(key)} = ${write(text)}`
  )
  return pairs.length > 0 ? `{ ${pairs.join(", ")} }` : "{}"
}

function writeKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : write(key)
}

/** The statements of a valid file, in order. */
function scan(text: string): Statement[] {
  const statements: Statement[] = []
  let table: string[] = []
  let at = text.startsWith("\ufeff") ? 1 : 0

  const skipString = () => {
    const quote = text.charAt(at)
    const isLong = text.startsWith(quote.repeat(3), at)
    const end = isLong ? quote.repeat(3) : quote
    at += end.length
    while (at < text.length && !text.startsWith(end, at))
      at += quote === '"' && text[at] === "\\" ? 2 : 1
    at += end.length
    // Up to two more quotes belong to the text of a long string.
    while (isLong && text[at] === quote) at++
  }
  const skipUntil = (isEnd: (char: string) => boolean) => {
    while (at < text.length && !isEnd(text.charAt(at)))
      if (text[at] === '"' || text[at] === "'") skipString()
      else at++
  }
  const skipLine = () => {
    const end = text.indexOf("\n", at)
    at = end < 0 ? text.length : end + 1
  }

  while (at < text.length) {
    const char = text.charAt(at)
    if (/\s/.test(char)) {
      at++
      continue
    }
    if (char === "#") {
      skipLine()
      continue
    }
    const start = at
    if (char === "[") {
      const isList = text[at + 1] === "["
      at += isList ? 2 : 1
      const keyStart = at
      skipUntil((next) => next === "]")
      table = readKey(text.slice(keyStart, at))
      const valueEnd = at
      skipLine()
      // The entries of a list of tables have no path of their own.
      if (isList) table = [...table, "[]"]
      statements.push({
        kind: "table",
        path: table,
        start,
        end: at,
        valueStart: valueEnd,
        valueEnd,
      })
      continue
    }
    skipUntil((next) => next === "=")
    const path = [...table, ...readKey(text.slice(start, at))]
    at++
    while (/[ \t]/.test(text.charAt(at))) at++
    const valueStart = at
    let depth = 0
    let valueEnd = at
    while (at < text.length) {
      const next = text.charAt(at)
      if (next === '"' || next === "'") skipString()
      else if (next === "#") {
        if (depth === 0) break
        const end = text.indexOf("\n", at)
        at = end < 0 ? text.length : end
        continue
      } else if (next === "\n" && depth === 0) break
      else {
        if (next === "[" || next === "{") depth++
        if (next === "]" || next === "}") depth--
        at++
        if (/\s/.test(next)) continue
      }
      valueEnd = at
    }
    skipLine()
    statements.push({
      kind: "pair",
      path,
      start,
      end: at,
      valueStart,
      valueEnd,
    })
  }
  return statements
}

function readKey(text: string): string[] {
  const path: string[] = []
  let value: unknown = parseToml(`${text.trim()} = 0`)
  while (isObject(value)) {
    const [key] = Object.keys(value)
    if (key === undefined) break
    path.push(key)
    value = value[key]
  }
  return path
}
