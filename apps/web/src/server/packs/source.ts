import { createHash } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import { basename, join, relative, sep } from "node:path"
import {
  AGENTS,
  canonicalJson,
  DEFAULT_LIMITS,
  type FileEntry,
  findPathCollisions,
  HookDefInput,
  hookScriptOf,
  ItemName,
  isIgnoredPath,
  isSafePath,
  MAX_PACK_SKILLS,
  type Manifest,
  McpServerInput,
  PACK_TIERS,
  type PackTier,
  parseBagPath,
  scanForSecrets,
  stripMcpSecrets,
} from "@agentbag/contract"
import { z } from "zod"

/** The packs in this repository. */
export const PACKS_FOLDER = join(import.meta.dirname, "../../../../../packs")

const ABOUT = "pack.json"
const MAX_PACK_BYTES = 2 * 1024 * 1024
/** A skill's description is shorter than this. */
const DESCRIPTION_LENGTH = 1024

/** Without pre-releases: a bag that follows the latest would receive them. */
const Version = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/, {
    error: "must look like 1.2.3",
  })

const PackJson = z
  .strictObject({
    slug: ItemName,
    name: z.string().trim().min(1).max(64),
    summary: z.string().trim().min(1).max(200),
    tier: z.enum(PACK_TIERS),
    agents: z.array(z.enum(AGENTS)).min(1),
    version: Version,
    /** What is new, by version. */
    changelog: z.record(Version, z.string().trim().min(1).max(2000)),
  })
  .refine(({ version, changelog }) => Object.hasOwn(changelog, version), {
    error: "has no entry for this version",
    path: ["changelog"],
  })

/** A pack that passed the check, as it is published. */
export type PackSource = {
  slug: string
  name: string
  summary: string
  tier: PackTier
  agents: string[]
  version: string
  /** What is new in this version. */
  changelog: string
  manifest: Manifest
  files: Map<string, Uint8Array>
}

/** What is wrong with a pack. It never repeats what a file holds. */
export class PackError extends Error {
  readonly problems: string[]

  constructor(slug: string, problems: string[]) {
    super([`The pack ${slug} is refused:`, ...problems].join("\n  "))
    this.name = "PackError"
    this.problems = problems
  }
}

/** Reads and checks the pack in a folder. The folder's name is its slug. */
export async function readPack(folder: string): Promise<PackSource> {
  const slug = basename(folder)
  const files = new Map<string, Uint8Array>()
  const entries = await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  })
  for (const entry of entries) {
    if (entry.isDirectory()) continue
    const file = join(entry.parentPath, entry.name)
    const path = relative(folder, file).split(sep).join("/")
    if (!entry.isFile()) throw new PackError(slug, [`${path}: is a link`])
    files.set(path, await readFile(file))
  }
  return checkPack(slug, files)
}

/** Checks the files of a pack's folder by path, or throws a `PackError`. */
export function checkPack(
  slug: string,
  folder: ReadonlyMap<string, Uint8Array>
): PackSource {
  const files = new Map(folder)
  const text = files.get(ABOUT)
  files.delete(ABOUT)
  if (!text) throw new PackError(slug, [`${ABOUT} is missing`])
  const read = parseJson(text, PackJson)
  const problems = "problems" in read ? read.problems.map(inAbout) : []
  if ("value" in read && read.value.slug !== slug) {
    problems.push(inAbout(`slug must be "${slug}", the name of the folder`))
  }

  for (const [path, bytes] of files) {
    const checked = checkFile(slug, path, bytes)
    problems.push(...checked.problems.map((problem) => `${path}: ${problem}`))
    files.set(path, checked.bytes)
  }
  problems.push(...checkSet(files))
  if (problems.length > 0 || "problems" in read) {
    throw new PackError(slug, problems)
  }

  const { changelog, version, ...about } = read.value
  return {
    ...about,
    version,
    changelog: changelog[version] ?? "",
    manifest: Object.fromEntries(
      Array.from(files, ([path, bytes]) => [path, entryOf(bytes)])
    ),
    files,
  }
}

const inAbout = (problem: string) => `${ABOUT}: ${problem}`

/** What is wrong with the files together. */
function checkSet(files: ReadonlyMap<string, Uint8Array>) {
  const problems: string[] = []
  if (files.size === 0) problems.push("The pack holds no files")
  for (const { paths } of findPathCollisions([...files.keys()])) {
    problems.push(`${paths.join(", ")}: cannot be written to the same disk`)
  }
  const skills = new Set<string>()
  let size = 0
  for (const [path, bytes] of files) {
    const place = parseBagPath(path)
    if (place?.kind === "skill") skills.add(place.name)
    const script = place?.kind === "hook" && scriptOf(bytes)
    if (script && !files.has(`hooks/scripts/${script}`)) {
      problems.push(`${path}: runs ${script}, which is not in the pack`)
    }
    size += bytes.length
  }
  for (const name of skills) {
    if (!files.has(`skills/${name}/SKILL.md`)) {
      problems.push(`skills/${name}: has no SKILL.md`)
    }
  }
  if (skills.size > MAX_PACK_SKILLS) {
    problems.push(`A pack holds at most ${MAX_PACK_SKILLS} skills`)
  }
  if (size > MAX_PACK_BYTES) {
    problems.push(`A pack holds at most ${MAX_PACK_BYTES} bytes`)
  }
  return problems
}

/** What is wrong with one file, and its bytes as they are published. */
function checkFile(
  slug: string,
  path: string,
  bytes: Uint8Array
): { problems: string[]; bytes: Uint8Array } {
  if (!isSafePath(path)) return { problems: ["is not a safe path"], bytes }
  if (isIgnoredPath(path)) return { problems: ["is never synced"], bytes }
  const place = parseBagPath(path)
  const isOurs = place?.kind !== "pack-instructions" || place.name === slug
  if (
    !place ||
    !isOurs ||
    place.kind === "instructions" ||
    place.kind === "memory" ||
    // Which programs of others run on a machine is for its user to say.
    place.kind === "plugin"
  ) {
    return { problems: ["does not belong in a pack"], bytes }
  }

  const problems = scanForSecrets(bytes).map(
    ({ rule, line }) => `looks like it holds a secret (${rule}, line ${line})`
  )
  if (bytes.length > DEFAULT_LIMITS.maxFileBytes) {
    problems.push(`holds at most ${DEFAULT_LIMITS.maxFileBytes} bytes`)
  }
  if (place.kind === "skill" && place.rest === "SKILL.md") {
    problems.push(...checkSkill(place.name, bytes))
  }
  if (place.kind !== "mcp" && place.kind !== "hook") return { problems, bytes }

  const read =
    place.kind === "mcp" ? readServer(bytes) : readHook(place.name, bytes)
  if ("problems" in read) {
    return { problems: [...problems, ...read.problems], bytes }
  }
  // In the form that a tool gives it when it reads it back.
  return { problems, bytes: Buffer.from(canonicalJson(read.value)) }
}

type Read<T> = { value: T } | { problems: string[] }

function parseJson<T>(bytes: Uint8Array, schema: z.ZodType<T>): Read<T> {
  let json: unknown
  try {
    json = JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    return { problems: ["is not JSON"] }
  }
  const { data, error } = schema.safeParse(json)
  if (!error) return { value: data }
  return {
    problems: error.issues.map(({ path, message }) =>
      [path.join("."), message].filter(Boolean).join(" ")
    ),
  }
}

function readServer(bytes: Uint8Array): Read<McpServerInput> {
  const read = parseJson(bytes, McpServerInput)
  if ("problems" in read) return read
  const { server, dropped } = stripMcpSecrets(read.value)
  if (dropped.length > 0) {
    return { problems: [`has unknown fields: ${dropped.join(", ")}`] }
  }
  // Also a value that only its name gives away, such as a short password.
  return canonicalJson(server) === canonicalJson(read.value)
    ? read
    : { problems: ["holds a credential where a placeholder belongs"] }
}

function readHook(name: string, bytes: Uint8Array): Read<HookDefInput> {
  const read = parseJson(bytes, HookDefInput)
  if ("problems" in read) return read
  const { command, event } = read.value
  if (read.value.name !== name) {
    return { problems: [`name must be "${name}", as the file`] }
  }
  // The tool passes on what such a script says only there.
  if (hookScriptOf(command) && event !== "stop") {
    return { problems: ["a script that the tool runs is for the event stop"] }
  }
  return read
}

/** The script of the pack that a hook runs through the tool. */
function scriptOf(bytes: Uint8Array) {
  const read = parseJson(bytes, HookDefInput)
  return "value" in read ? hookScriptOf(read.value.command) : null
}

function checkSkill(folder: string, bytes: Uint8Array) {
  const text = new TextDecoder().decode(bytes)
  const [, header] = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text) ?? []
  if (header === undefined) return ["has no front matter"]
  const problems: string[] = []
  const name = fieldOf(header, "name")
  if (name !== folder) {
    problems.push(`name in the front matter must be "${folder}"`)
  }
  const description = fieldOf(header, "description")
  if (!description) {
    problems.push(
      "needs a description in the front matter: one line, in quotes when it holds special characters"
    )
  } else if (description.length >= DESCRIPTION_LENGTH) {
    problems.push(`description must be under ${DESCRIPTION_LENGTH} characters`)
  }
  return problems
}

/**
 * A one-line text in front matter. `undefined` for any other form of YAML, which
 * the agents do not all read the same way.
 */
function fieldOf(header: string, key: string): string | undefined {
  const lines = header.split("\n")
  const at = lines.findIndex((line) => line.startsWith(`${key}:`))
  const value = lines[at]?.slice(key.length + 1).trim()
  // An indented line would go on with the text.
  if (!value || /^\s+\S/.test(lines[at + 1] ?? "")) return undefined
  if (value.startsWith('"')) {
    return /^"(?:[^"\\]|\\["\\])*"$/.test(value) ? JSON.parse(value) : undefined
  }
  if (value.startsWith("'")) {
    return /^'(?:[^']|'')*'$/.test(value)
      ? value.slice(1, -1).replaceAll("''", "'")
      : undefined
  }
  const isPlain = !/^[-?:,[\]{}#&*!|>%@`]|:(?:\s|$)|\s#/.test(value)
  return isPlain ? value : undefined
}

function entryOf(bytes: Uint8Array): FileEntry {
  const sha256 = createHash("sha256").update(bytes).digest("hex")
  // Windows knows no executable bit, so the first line says it.
  const isProgram = bytes[0] === 0x23 && bytes[1] === 0x21
  const file = { sha256, size: bytes.length }
  return isProgram ? { ...file, exec: true } : file
}
