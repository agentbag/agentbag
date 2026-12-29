import { rm, stat } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import {
  AGENT_NAMES,
  type Agent,
  CLI_NAME,
  parseBagPath,
  parseBlock,
  removeBlock,
  renderBlock,
  replaceBlock,
} from "@agentbag/contract"
import {
  identityOf,
  lookAt,
  Refused,
  readIfThere,
  sha256,
  writeInside,
} from "../disk.ts"
import { messageOf } from "../io.ts"
import {
  decode,
  editText,
  keepCopy,
  nothingFound,
  readBackup,
  readText,
  type SettingsFile,
} from "./settings.ts"
import type { Found, Outcome, Place, Scan, Source } from "./types.ts"

type Section = { path: string; text: string }

/** In the agent's folder. `null` when it has no such file. */
export const INSTRUCTIONS_FILE: Record<Agent, string | null> = {
  claude: "CLAUDE.md",
  codex: "AGENTS.md",
  copilot: "copilot-instructions.md",
  // Its rules for all projects are only in the app's settings.
  cursor: null,
  grok: "AGENTS.md",
  gemini: "GEMINI.md",
  antigravity: "AGENTS.md",
  opencode: "AGENTS.md",
  devin: "AGENTS.md",
  // It reads every file of this folder.
  cline: `rules/${CLI_NAME}.md`,
  amp: "AGENTS.md",
  droid: "AGENTS.md",
  kiro: "steering/AGENTS.md",
  qwen: "QWEN.md",
  goose: "AGENTS.md",
  zed: "AGENTS.md",
  junie: "AGENTS.md",
}

/**
 * Files that an agent reads only as long as its own one is not there. Making
 * ours would take away what the user told the agent in them.
 */
const READ_INSTEAD: Partial<Record<Agent, (place: Place) => string[]>> = {
  // Not `CLAUDE_CONFIG_DIR`: OpenCode names only this place.
  opencode: ({ home }) => [join(home.root, ".claude", "CLAUDE.md")],
  amp: ({ home }) =>
    ["AGENT.md", "CLAUDE.md"].map((name) => join(home.agents.amp, name)),
}

/** The one of those files that holds more than the bag has for everyone. */
async function readInstead(
  place: Place,
  { agent, path }: SettingsFile
): Promise<string | undefined> {
  const others = READ_INSTEAD[agent]?.(place) ?? []
  if (others.length === 0 || (await lookAt(path))) return undefined
  for (const other of others) {
    // One that cannot be read is the user's too.
    const text = await readText(other).catch(() => "?")
    if (text === null) continue
    const block = parseBlock(text)
    const isOurs = (block?.sections ?? []).every(
      (each) => each.path !== "instructions/claude.md"
    )
    const outside = block ? block.before + block.after : text
    if (outside.trim() !== "" || !isOurs) return other
  }
  return undefined
}

/** Our block in an agent's personal instructions. */
export function instructions(place: Place, file: SettingsFile): Source {
  const { agent, path } = file
  const own = `instructions/${agent}.md`
  const belongs = (bagPath: string) =>
    bagPath === own ||
    bagPath === "instructions/shared.md" ||
    parseBagPath(bagPath)?.kind === "pack-instructions"

  return {
    id: `instructions:${agent}:${path}`,
    agent,
    label: path,
    belongs,
    takes: () => true,

    async scan(): Promise<Scan> {
      let text: string | null
      try {
        text = await readText(path)
      } catch (error) {
        return nothingFound(path, messageOf(error))
      }
      if (text === null) {
        const other = await readInstead(place, file)
        if (!other) return nothingFound()
        const why = `is not made, because ${AGENT_NAMES[agent]} would then no longer read ${other}`
        return nothingFound(path, why)
      }
      const { mtimeMs } = await stat(path)
      const foundAt = (bagPath: string, content: string): Found => {
        const bytes = Buffer.from(content)
        const entry = { sha256: sha256(bytes), size: bytes.length }
        return { path: bagPath, entry, bytes, hash: entry.sha256, mtimeMs }
      }
      const block = parseBlock(text)
      const found = new Map<string, Found>()
      if (block) {
        for (const section of joined(block.sections))
          if (belongs(section.path))
            found.set(section.path, foundAt(section.path, section.text))
      } else if (isAdopted(place, agent, text)) {
        const { ledger, maxFileBytes } = place
        const known = ledger.sources[`instructions:${agent}:${path}`]
        if (Buffer.byteLength(text) > maxFileBytes)
          return nothingFound(path, "is too large")
        if (!known?.items[own])
          found.set(own, {
            ...foundAt(own, text),
            hash: `outside:${sha256(text)}`,
            isOutside: true,
          })
      }
      const outside = block ? block.before + block.after : text
      const hasMore = found.size === 0 || block !== null
      return {
        identity: await identityOf(dirname(path)),
        isThere: block !== null,
        found,
        isUnclear: () => false,
        notes:
          hasMore && outside.trim() !== ""
            ? [
                {
                  kind: "skipped",
                  what: path,
                  why: "has text outside our block, which stays on this machine",
                },
              ]
            : [],
      }
    },

    async commit(operations, packs) {
      const outcomes = new Map<string, Outcome>()
      const other = await readInstead(place, file)
      if (other) {
        const why = `the agent reads ${other} instead`
        for (const { path: bagPath, next } of operations)
          outcomes.set(
            bagPath,
            next ? { kind: "unsupported", why } : { kind: "done", hash: "" }
          )
        return outcomes
      }
      const change = (text: string): string => {
        outcomes.clear()
        const block = parseBlock(text)
        const sections = new Map(
          joined(block?.sections ?? []).map((each) => [each.path, each.text])
        )
        let base = text
        for (const { path: bagPath, current, next } of operations) {
          if (!next) sections.delete(bagPath)
          else {
            try {
              sections.set(bagPath, decode(next.bytes))
            } catch (error) {
              outcomes.set(bagPath, {
                kind: "unsupported",
                why: messageOf(error),
              })
              continue
            }
            // The user's text moves into the block.
            if (
              current?.isOutside &&
              !block &&
              sha256(text) === hashIn(current)
            )
              base = ""
          }
          outcomes.set(bagPath, { kind: "done", hash: "" })
        }
        const ordered = inOrder(sections, packs)
        if (ordered.length === 0) return removeBlock(base)
        const old = joined(block?.sections ?? [])
        const isSame =
          block !== null &&
          JSON.stringify(old) === JSON.stringify(ordered) &&
          old.length === block.sections.length
        if (isSame) return text
        const result = replaceBlock(base, renderBlock(ordered))
        const back = parseBlock(result)?.sections ?? []
        if (JSON.stringify(back) !== JSON.stringify(ordered))
          throw new Refused("cannot hold these instructions")
        for (const { path: bagPath, text: content } of back) {
          const outcome = outcomes.get(bagPath)
          if (outcome?.kind === "done") outcome.hash = sha256(content)
        }
        return result
      }
      try {
        const moving = operations.find(
          (each) => each.next && each.current?.isOutside
        )
        if (moving?.current) await keepMoved(place, file, moving.current.bytes)
        else if (operations.some(({ isOwn }) => isOwn))
          await keepCopy(place, file)
        await editText(place, file, change)
      } catch (error) {
        const why = messageOf(error)
        for (const { path: bagPath } of operations)
          outcomes.set(bagPath, { kind: "refused", why })
      }
      // An unchanged section keeps the hash of its text.
      for (const { path: bagPath, next } of operations) {
        const outcome = outcomes.get(bagPath)
        if (next && outcome?.kind === "done" && outcome.hash === "")
          outcome.hash = sha256(decode(next.bytes))
      }
      return outcomes
    },
  }
}

function hashIn(found: Found): string {
  return found.hash.replace(/^outside:/, "")
}

export function isAdopted(place: Place, agent: Agent, text: string): boolean {
  if (text.trim() === "") return false
  return place.isSetup || place.ledger.adopt[agent] === sha256(text)
}

/** A section that someone copied counts once, with all of its text. */
function joined(sections: Section[]): Section[] {
  const texts = new Map<string, string>()
  for (const { path, text } of sections) {
    const before = texts.get(path)
    texts.set(path, before === undefined ? text : `${before}\n${text}`)
  }
  return Array.from(texts, ([path, text]) => ({ path, text }))
}

function inOrder(sections: Map<string, string>, packs: string[]): Section[] {
  const rank = (path: string) => {
    const known = parseBagPath(path)
    if (known?.kind === "pack-instructions") {
      const index = packs.indexOf(known.name)
      return index < 0 ? packs.length : index
    }
    return packs.length + (path === "instructions/shared.md" ? 1 : 2)
  }
  return Array.from(sections, ([path, text]) => ({ path, text })).sort(
    (a, b) => rank(a.path) - rank(b.path)
  )
}

/**
 * Puts the user's own text back where our block was. Sections that hold edits
 * we never sent stay in the file as plain text. `sent` has the hashes of the
 * sections as they were synced.
 */
export async function restoreInstructions(
  place: Place,
  file: SettingsFile,
  sent: Record<string, { hash: string }>
): Promise<void> {
  const { agent, path } = file
  const text = await readText(path)
  if (text === null) return
  const block = parseBlock(text)
  const name = place.ledger.moved[path]
  const moved = name
    ? await readIfThere(join(place.state.folder, ...name.split("/")))
    : null
  const backup = await readBackup(place, path)
  let result: Uint8Array = Buffer.from(text)
  if (block) {
    const outside = removeBlock(text)
    const unsent = joined(block.sections).filter(
      (each) => sent[each.path]?.hash !== sha256(each.text)
    )
    const hasNewer = unsent.some(
      (each) => each.path === `instructions/${agent}.md`
    )
    const parts = [
      ...(moved && !hasNewer ? [decode(moved)] : []),
      ...unsent.map((each) => each.text),
      ...(outside.trim() === "" ? [] : [outside]),
    ]
    if (parts.length === 0 && !backup) return rm(path, { force: true })
    result =
      parts.length === 0 && backup ? backup : Buffer.from(parts.join("\n\n"))
  } else if (text.trim() === "") {
    // The bag lost its text since, and the file its block with it.
    if (backup === null) return rm(path, { force: true })
    result = moved ?? backup ?? result
  }
  if (decode(result) !== text)
    await writeInside(dirname(path), basename(path), result, {
      check: async () => {
        if ((await readText(path)) !== text)
          throw new Refused("was changed just now")
      },
    })
  // A copy goes only when its text is in the file again.
  const isBack = (copy: Uint8Array) =>
    decode(result).includes(decode(copy).trim())
  if (name && moved && isBack(moved)) await place.state.dropBackup(name)
  const whole = place.ledger.backups[path]
  if (whole && backup && isBack(backup)) await place.state.dropBackup(whole)
}

/** Keeps the text that moves into the block, for `uninstall`. */
async function keepMoved(
  place: Place,
  { agent, path }: SettingsFile,
  bytes: Uint8Array
): Promise<void> {
  const name = `backup/${agent}/moved/${sha256(path).slice(0, 8)}-${basename(path)}`
  await writeInside(place.state.folder, name, bytes, { isPrivate: true })
  place.ledger.moved[path] = name
  await place.state.saveLedger(place.ledger)
}
