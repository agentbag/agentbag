import {
  BAG_PARTS,
  type BagPart,
  CLI_NAME,
  PART_NAMES,
  type PartReport,
} from "@agentbag/contract"
import { partOf } from "./adapters/adapter.ts"
import { unnamedMemory } from "./adapters/apply.ts"
import { adapterFor, commonSources } from "./adapters/index.ts"
import type { Place } from "./adapters/types.ts"
import {
  activeAgents,
  adoptHandedBack,
  noteLocal,
  noteUnnamedMemory,
  takeOut,
} from "./agent-choice.ts"
import type { Io } from "./io.ts"
import { type Config, type Note, partsOffIn } from "./state.ts"
import type { Machine } from "./sync.ts"

/** Keeps the choice for the next runs and for the rest of this one. */
export function setPartsOff(
  { place, config }: Pick<Machine, "place" | "config">,
  partsOff: string[]
): void {
  config.partsOff = place.partsOff = partsOff
  config.knownParts = [...BAG_PARTS]
  // What a tool from before the parts goes by.
  if (config.consent) config.consent.memory = !partsOff.includes("memory")
}

/**
 * Does what the user chose to sync on this machine, here or on the website:
 * what was written for a part that was switched off is taken back, and one that
 * was switched on is written again. The list is not there on a server from
 * before the choice.
 */
export async function followParts(
  machine: Machine,
  chosen: string[] | undefined
): Promise<Note[]> {
  const { place, config, client } = machine
  if (chosen) {
    let partsOff = chosen
    // It was agreed to at a setup before the server could be told.
    const isAgreed = config.partsOff === null && config.consent?.memory
    if (isAgreed && chosen.includes("memory")) {
      await client.updateMachine({ partChoice: { part: "memory", on: true } })
      partsOff = chosen.filter((part) => part !== "memory")
    }
    for (const part of BAG_PARTS) {
      const before = partsOffIn(config)
      const isOff = before.includes(part)
      if (isOff === partsOff.includes(part)) continue
      const others = before.filter((each) => each !== part)
      if (isOff) await keepLocal(machine, part, others)
      setPartsOff(machine, isOff ? others : [...others, part])
      noteAsked(config, part)
      // Before the first file is removed: no later run may take that for
      // deletes.
      await place.state.saveConfig(config)
    }
    setPartsOff(machine, [...partsOffIn(config)])
  }
  const notes: Note[] = []
  for (const part of BAG_PARTS)
    if (place.partsOff.includes(part))
      notes.push(
        ...(await takeOut(machine, { isOwn: (id) => partOf(id) === part }))
      )
  return notes
}

/**
 * Nobody is asked when a part is switched on from the website, so nothing of it
 * that is on this machine by then is sent.
 */
async function keepLocal(
  { place, config }: Machine,
  part: BagPart,
  partsOff: string[]
): Promise<void> {
  const next = { ...place, partsOff }
  const sources = new Map(commonSources(next).map((each) => [each.id, each]))
  for (const agent of activeAgents(config)) {
    if (part === "instructions") await adoptHandedBack(place, agent)
    for (const source of await adapterFor(next, agent).sources())
      sources.set(source.id, source)
  }
  for (const source of sources.values())
    if (partOf(source.id) === part) await noteLocal(place, source)
  if (part === "memory") await noteUnnamedMemory(next)
  await place.state.saveLedger(place.ledger)
}

/**
 * Forgets that the things of all parts, or of one, were not shown yet: now they
 * are. Memory without a name in the bag cannot be shown, so it stays noted.
 */
export function forgetLocal(
  { ledger }: Place,
  shown: Iterable<string>,
  only?: BagPart
): Record<string, string[]> {
  const named = new Set([...shown].map(unnamedMemory))
  return Object.fromEntries(
    Object.entries(ledger.local).filter(
      ([id]) =>
        (only && partOf(id) !== only) ||
        (id.startsWith("memory::") && !named.has(id))
    )
  )
}

/** What the server is told about the parts of the bag here. */
export function reportParts({ place }: Pick<Machine, "place">): PartReport[] {
  return BAG_PARTS.map((part) => ({
    part,
    state: place.partsOff.includes(part) ? "off" : "synced",
  }))
}

/** The user has chosen it, so setup does not ask about it any more. */
export function noteAsked(config: Config, part: BagPart): void {
  if (part === "memory") config.isMemoryAsked = true
  if (part === "plugins") config.isPluginsAsked = true
}

/** What a yes to plugins means, before anything of it is sent or written. */
export function explainPlugins(io: Io): void {
  io.out(
    "Plugins are other people's programs. Your bag can hold the list of those you use: their names and where they come from, not their files. Your agents then download and run them on this machine by themselves, also ones that you add on another machine or on the website."
  )
  io.out(`You can switch it off at any time: ${CLI_NAME} parts off plugins`)
}

/** What a yes to memory means, before anything of it is sent. */
export function explainMemory(io: Io): void {
  io.out(
    "Claude Code keeps notes about each project. Your bag can hold them too, for repositories that have a remote address. Secrets are held back."
  )
  io.out(`You can switch it off at any time: ${CLI_NAME} parts off memory`)
}

export const partList = (parts: readonly string[]): string =>
  BAG_PARTS.filter((part) => parts.includes(part))
    .map((part) => PART_NAMES[part])
    .join(", ")
