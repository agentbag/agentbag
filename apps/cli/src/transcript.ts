import { join } from "node:path"
import {
  ItemName,
  isSafePath,
  type SkillUpdateAgent,
  scanForSecrets,
} from "@agentbag/contract"
import type { Home } from "./home.ts"
import { isObject } from "./json-edit.ts"
import type { Session } from "./state.ts"

/** A part of a session: something that was said, or a tool and its answer. */
type Piece = {
  text: string
  /** Skills whose files it read or whose name it called. */
  skills: string[]
}

/**
 * Who a session belongs to, from what its agent hands to the hook. Claude Code
 * and Codex give the path of the transcript, Copilot only the session's id.
 * `null` when that cannot be told.
 */
export function sessionFrom(
  input: string,
  home: Home,
  at: string
): Session | null {
  const payload = parse(input)
  if (!isObject(payload)) return null
  const cwd = typeof payload.cwd === "string" ? payload.cwd : null
  const { sessionId, session_id, transcript_path } = payload
  if (isId(sessionId)) {
    const folder = join(home.agents.copilot, "session-state", sessionId)
    const transcript = join(folder, "events.jsonl")
    return { id: sessionId, agent: "copilot", cwd, transcript, at }
  }
  if (!isId(session_id) || typeof transcript_path !== "string") return null
  const file = flat(transcript_path)
  const agent = (["claude", "codex"] as const).find((each) =>
    file.toLowerCase().startsWith(`${flat(home.agents[each]).toLowerCase()}/`)
  )
  if (!agent || file.split("/").includes("..")) return null
  return { id: session_id, agent, cwd, transcript: transcript_path, at }
}

/** It becomes the name of a file. */
function isId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9-]{8,64}$/.test(value)
}

/**
 * Reads a transcript, one JSON value on each line. No agent promises its form,
 * so what is not known is left out: then no skill is found, and nothing runs.
 */
export function readTranscript(
  agent: SkillUpdateAgent,
  text: string,
  home: Home
): Piece[] {
  const folders = skillFolders(home)
  return text.split("\n").flatMap((line) => {
    const event = parse(line)
    return isObject(event) ? READERS[agent](event, folders) : []
  })
}

type Reader = (event: Record<string, unknown>, folders: string[]) => Piece[]

const READERS: Record<SkillUpdateAgent, Reader> = {
  claude({ type, message }, folders) {
    if (!isObject(message)) return []
    const { content } = message
    if (typeof content === "string")
      return [{ text: `${type}: ${content}`, skills: typedCommands(content) }]
    return list(content).flatMap((block) => {
      if (block.type === "text" && typeof block.text === "string")
        return [
          { text: `${type}: ${block.text}`, skills: typedCommands(block.text) },
        ]
      if (block.type === "tool_result")
        return [{ text: `result: ${plain(block.content)}`, skills: [] }]
      if (block.type !== "tool_use") return []
      const { name, input } = block
      const called = name === "Skill" && isObject(input) ? input.skill : null
      return [toolPiece(name, input, folders, called)]
    })
  },

  codex({ type, payload }, folders) {
    if (type !== "response_item" || !isObject(payload)) return []
    const { type: kind, name, role } = payload
    if (kind === "message" && (role === "user" || role === "assistant")) {
      const text = plain(payload.content)
      // A skill that the user named arrives as a message with its path.
      const paths = [
        ...text.matchAll(
          /<skill>\s*<name>[^<]*<\/name>\s*<path>([^<]*)<\/path>/g
        ),
      ]
      const skills = paths.flatMap(([, path = ""]) => skillsIn(path, folders))
      return [{ text: `${role}: ${text}`, skills }]
    }
    if (kind === "function_call") {
      const { arguments: input } = payload
      const read = typeof input === "string" ? (parse(input) ?? input) : input
      return [toolPiece(name, read, folders)]
    }
    if (kind === "custom_tool_call")
      return [toolPiece(name, payload.input, folders)]
    if (kind === "local_shell_call")
      return [toolPiece("shell", payload.action, folders)]
    if (kind === "function_call_output" || kind === "custom_tool_call_output")
      return [{ text: `result: ${plain(payload.output)}`, skills: [] }]
    return []
  },

  copilot({ type, data }, folders) {
    if (!isObject(data)) return []
    if (type === "user.message" || type === "assistant.message") {
      const who = type.slice(0, type.indexOf("."))
      return [{ text: `${who}: ${plain(data.content)}`, skills: [] }]
    }
    if (type === "skill.invoked") {
      const skills = skillsIn(plain(data.path), folders)
      return [{ text: `skill: ${plain(data.name)}`, skills }]
    }
    if (type === "tool.execution_start")
      return [toolPiece(data.toolName, data.arguments, folders)]
    if (type === "tool.execution_complete") {
      const { result, error } = data
      const output = isObject(result) ? result.content : error
      return [{ text: `result: ${plain(output)}`, skills: [] }]
    }
    return []
  },
}

function toolPiece(
  name: unknown,
  input: unknown,
  folders: string[],
  called: unknown = null
): Piece {
  const text = plain(input)
  const skills = skillsIn(text, folders)
  if (typeof called === "string") skills.push(called)
  return { text: `tool ${plain(name)}: ${text}`, skills }
}

/** Skills that the user started by name, such as `/review`. */
function typedCommands(text: string): string[] {
  const found = text.matchAll(/<command-name>\/?([^<]+)<\/command-name>/g)
  return [...found].map(([, name = ""]) => name)
}

/** Every way in which a command may write the folders that hold our skills. */
function skillFolders({ root, agents, shared }: Home): string[] {
  const home = flat(root)
  return [join(agents.claude, "skills"), join(shared, "skills")].flatMap(
    (path) => {
      const folder = flat(path)
      const rest = folder.startsWith(`${home}/`)
        ? folder.slice(home.length)
        : null
      const drive = /^([A-Za-z]):(.*)$/.exec(folder)
      return [
        folder,
        ...(drive ? [`/${drive[1]}${drive[2]}`] : []),
        ...(rest === null
          ? []
          : ["~", "$HOME", "$" + "{HOME}", "$env:USERPROFILE"].map(
              (v) => v + rest
            )),
      ]
    }
  )
}

/** The skills with a file whose path is in the text. */
function skillsIn(text: string, folders: string[]): string[] {
  const read = flat(text)
  const lower = read.toLowerCase()
  const skills: string[] = []
  for (const folder of folders) {
    const start = `${folder.toLowerCase()}/`
    for (let at = lower.indexOf(start); at >= 0; ) {
      const [, name] =
        /^([a-z0-9-]+)\//.exec(read.slice(at + start.length)) ?? []
      if (name) skills.push(name)
      at = lower.indexOf(start, at + start.length)
    }
  }
  return skills
}

/** The model provider that a session of Codex names, or `null`. */
export function providerOf(
  agent: SkillUpdateAgent,
  text: string
): string | null {
  if (agent !== "codex") return null
  for (const line of text.split("\n")) {
    const event = parse(line)
    if (!isObject(event) || event.type !== "session_meta") continue
    const { payload } = event
    if (isObject(payload) && typeof payload.model_provider === "string")
      return payload.model_provider
  }
  return null
}

/** The skills that a session used, in the order of their first use. */
export function skillsOf(pieces: Piece[]): string[] {
  const names = new Set(pieces.flatMap(({ skills }) => skills))
  return [...names].filter(
    (name) => ItemName.safeParse(name).success && isSafePath(`skills/${name}/x`)
  )
}

/** The most that an agent gets to read of a session. */
export const MAX_EXCERPT = 200 * 1024
/** Of one thing that was said, or of one answer of a tool. */
const MAX_PIECE = 4_000
/** The scanner would need too long for more. */
const MAX_SCANNED = 1024 * 1024
/** What a program prints to a terminal to colour its text. */
const COLOURS = /(?!\n|\t)\p{Cc}\[[0-9;:?]*[A-Za-z]/gu
const LEFT_OUT = "[left out: looked like a secret]"

/**
 * What happened since the skill was first used, as text without secrets. The
 * middle goes when it is too long. `null` when not every secret can be removed.
 */
export function excerptOf(pieces: Piece[], skill: string): string | null {
  const start = pieces.findIndex(({ skills }) => skills.includes(skill))
  if (start < 0) return null
  const texts = pieces.slice(start).map(({ text }) => {
    if (text.length > MAX_SCANNED) return "[a long text was left out]"
    // The whole text is looked through before it is cut: a secret that lost its
    // end no longer looks like one.
    const safe = withoutSecrets(text)
    if (safe === null) return LEFT_OUT
    return safe.length > MAX_PIECE ? `${safe.slice(0, MAX_PIECE)} [cut]` : safe
  })

  const half = MAX_EXCERPT / 2 - 100
  const take = (from: string[]) => {
    let size = 0
    const taken = from.findIndex((text) => {
      size += Buffer.byteLength(text) + 2
      return size > half
    })
    return taken < 0 ? from.length : taken
  }
  const first = take(texts)
  const rest = texts.slice(first).reverse()
  const last = rest.slice(0, take(rest)).reverse()
  const isCut = first + last.length < texts.length
  const all = [
    ...texts.slice(0, first),
    ...(isCut ? ["[the middle was left out]"] : []),
    ...last,
  ]
  return withoutSecrets(all.join("\n\n"))
}

/** Takes out each line in which the scanner finds a secret. */
export function withoutSecrets(text: string): string | null {
  // With many control characters it takes text for a binary file. A space in
  // the place of each, or what follows would look like the end of a word.
  const lines = text
    .replace(/\r\n?/g, "\n")
    .replace(COLOURS, " ")
    .replace(/(?!\n|\t)\p{Cc}/gu, " ")
    .split("\n")
  for (let round = 0; round < 10; round++) {
    const findings = scanForSecrets(Buffer.from(lines.join("\n")))
    if (findings.length === 0) return lines.join("\n")
    for (const { rule, line } of findings) {
      // The value may be on the line below its name, and a key goes on to its
      // last line.
      let end = line + 1
      if (rule === "private-key") {
        while (end < lines.length && !lines[end - 1]?.includes("-----END"))
          end++
      }
      for (let i = line - 1; i < Math.min(end, lines.length); i++)
        lines[i] = i === line - 1 ? LEFT_OUT : ""
    }
  }
  return null
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isObject) : []
}

/** Values as text, without the escapes of JSON, which hide a secret. */
function plain(value: unknown): string {
  if (typeof value === "string") return value
  if (value === null || value === undefined) return ""
  if (Array.isArray(value)) return value.map(plain).join("\n")
  if (!isObject(value)) return String(value)
  if (typeof value.text === "string") return value.text
  return Object.entries(value)
    .map(([key, each]) => `${key}: ${plain(each)}`)
    .join("\n")
}

function flat(path: string): string {
  return path.replace(/\\+/g, "/")
}
