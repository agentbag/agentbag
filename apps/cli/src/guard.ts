import { posix } from "node:path"
import { scanForSecrets } from "@agentbag/contract"
import type { DiskFile, Tree } from "./disk.ts"

/** The most that a skill may grow in one update. */
const MOST_GROWTH = 1.2
/** The least that has to be left of a file. */
const LEAST_LEFT = 0.7
const MAX_DESCRIPTION = 1024
/** What an update may write: text that is read, never something that runs. */
const TEXT_FILE = /\.md$/i
const SKILL_FILE = /^skill\.md$/i
/** Files that an agent follows without being asked to. */
const INSTRUCTIONS =
  /^(?:agents|agents\.override|claude|claude\.local|gemini|copilot-instructions|.*\.instructions)\.md$/i

export type SkillFiles = Map<string, Pick<DiskFile, "bytes" | "exec">>

export class Rejected extends Error {}

/**
 * Checks what an agent made of a skill, by path in the folder of the skill, and
 * gives the files to change. It throws `Rejected` for anything that is not a
 * small change of the skill's own text.
 */
export function checkResult(
  before: SkillFiles,
  { files, skipped }: Tree,
  maxFileBytes: number
): SkillFiles {
  const reject = (why: string): never => {
    throw new Rejected(why)
  }
  for (const [path, why] of skipped) reject(`${path} ${why}`)
  for (const path of before.keys())
    if (!files.has(path)) reject(`${path} was removed`)

  const changed: SkillFiles = new Map()
  for (const [path, file] of files) {
    const old = before.get(path)
    if (old && Buffer.compare(old.bytes, file.bytes) === 0) {
      if (
        (old.exec ?? false) !== (file.exec ?? false) &&
        file.exec !== undefined
      )
        reject(`${path} can be run now`)
      continue
    }
    if (!TEXT_FILE.test(path)) reject(`${path} is not a Markdown file`)
    if (!old && isSkillFile(path)) reject(`${path} is a new skill`)
    if (INSTRUCTIONS.test(posix.basename(path)))
      reject(`${path} holds instructions of its own`)
    if (file.exec) reject(`${path} can be run`)
    if (file.bytes.length > maxFileBytes) reject(`${path} is too large`)
    const text = textOf(file.bytes)
    if (text === null || text.startsWith("#!"))
      return reject(`${path} is not a text of the skill`)
    if (scanForSecrets(file.bytes, path).length > 0)
      reject(`${path} looks like it holds a secret`)
    changed.set(path, file)
  }
  if (changed.size === 0) return changed

  if (commandsIn(files) !== commandsIn(before))
    reject("a command that runs by itself changed")
  for (const [path, { bytes }] of changed) {
    const old = before.get(path)
    if (old && isSkillFile(path)) {
      const why = checkHeader(textOf(old.bytes) ?? "", textOf(bytes) ?? "")
      if (why) reject(`${path}: ${why}`)
    }
    if (old && bytes.length < old.bytes.length * LEAST_LEFT)
      reject(`${path} shrank by more than three tenths`)
  }
  if (sizeOf(files) > sizeOf(before) * MOST_GROWTH)
    reject("the skill grew by more than a fifth")
  const known = addressesIn(before)
  const added = [...addressesIn(changed)].find((each) => !known.has(each))
  if (added) reject(`it added the web address ${added.slice(0, 100)}`)
  return changed
}

const isSkillFile = (path: string) => SKILL_FILE.test(posix.basename(path))

/** Of the Markdown files: next to a large image any growth would look small. */
const sizeOf = (files: SkillFiles) =>
  [...files].reduce(
    (sum, [path, { bytes }]) => sum + (TEXT_FILE.test(path) ? bytes.length : 0),
    0
  )

function textOf(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    return text.includes("\0") ? null : text
  } catch {
    return null
  }
}

/**
 * Everything in the skill that Claude Code runs when it loads the skill, before
 * anyone has read it: what stands in "!`...`", and blocks that begin with
 * "```!". In doubt it takes more, so each has the character before it, which
 * decides whether it runs, and two ends: at the next fence, and at a line that
 * holds nothing but one.
 */
function commandsIn(files: SkillFiles): string {
  const found: string[][] = []
  for (const path of [...files.keys()].sort()) {
    if (!TEXT_FILE.test(path)) continue
    const text = textOf(files.get(path)?.bytes ?? new Uint8Array()) ?? ""
    for (const { index } of text.matchAll(/!(?=`)/g)) {
      const [ticks = ""] = /^`+/.exec(text.slice(index + 1)) ?? []
      const close = text.indexOf(ticks, index + 1 + ticks.length)
      const command = text.slice(index, close < 0 ? undefined : close)
      found.push([path, text[index - 1] ?? "", command])
    }
    for (const { index, 0: opening, 1: fence = "" } of text.matchAll(
      /(`{3,}|~{3,})[ \t]*!/g
    )) {
      const block = text.slice(index + opening.length)
      const mark = fence.slice(0, 1)
      const line = new RegExp(
        `\\n[ \\t>]*${mark}{${fence.length},}[ \\t]*(?:\\r?\\n|$)`
      )
      const ends = [block.indexOf(mark.repeat(3)), block.search(line)]
      for (const end of ends)
        found.push([path, opening, block.slice(0, end < 0 ? undefined : end)])
    }
  }
  return JSON.stringify(found)
}

/**
 * The web addresses in the texts, up to the next space: what follows a known
 * address without one could turn it into another.
 */
function addressesIn(files: SkillFiles): Set<string> {
  const found = new Set<string>()
  for (const { bytes } of files.values())
    for (const [address] of (textOf(bytes) ?? "").matchAll(
      /(?:https?:\/\/|(?<![\w.-])www\.)[^\s<>]*/gi
    ))
      found.add(address.replace(/[)\]}"'`.,;:!?*_|]+$/, ""))
  return found
}

/**
 * The front matter also grants tools and sets hooks, so only the description
 * may change in it.
 */
function checkHeader(before: string, after: string): string | null {
  const [old, now] = [headerOf(before), headerOf(after)]
  if (!old || !now) return "it has no front matter with a description"
  if (old.others !== now.others)
    return "the front matter changed in more than its description"
  if (now.body.trim() === "") return "it has no text left"
  if (old.description === now.description) return null
  const value = oneLine(now.description)
  if (value === null) return "the description is not on one line"
  return value.length < MAX_DESCRIPTION
    ? null
    : `the description has ${MAX_DESCRIPTION} characters or more`
}

function headerOf(
  text: string
): { description: string; others: string; body: string } | null {
  const [all = "", header] =
    /^\ufeff?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text) ?? []
  if (header === undefined) return null
  const lines = header.split(/\r?\n/)
  const start = lines.findIndex((line) => line.startsWith("description:"))
  if (start < 0) return null
  let end = start + 1
  // What is indented below it belongs to it.
  while (end < lines.length && /^(?:[ \t]|$)/.test(lines[end] ?? "")) end++
  return {
    description: lines.slice(start, end).join("\n"),
    others: [...lines.slice(0, start), "", ...lines.slice(end)].join("\n"),
    body: text.slice(all.length),
  }
}

/** The text of a field that every agent reads alike, or `null`. */
function oneLine(field: string): string | null {
  if (field.includes("\n")) return null
  const value = field.slice(field.indexOf(":") + 1).trim()
  if (/^"(?:[^"\\]|\\["\\])*"$/.test(value)) return JSON.parse(value)
  if (/^'(?:[^']|'')*'$/.test(value))
    return value.slice(1, -1).replaceAll("''", "'")
  const isPlain =
    /^[^\s"'\-?:,[\]{}#&*!|>%@`]/.test(value) && !/:(?:\s|$)|\s#/.test(value)
  return isPlain ? value : null
}
