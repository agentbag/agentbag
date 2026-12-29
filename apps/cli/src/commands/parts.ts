import {
  BAG_PARTS,
  type BagPart,
  CLI_NAME,
  PART_NAMES,
} from "@agentbag/contract"
import { partOf } from "../adapters/adapter.ts"
import { activeAdapters, commonSources } from "../adapters/index.ts"
import type { Place } from "../adapters/types.ts"
import { noteAdoption } from "../agent-choice.ts"
import { findChanges, scanAll } from "../changes.ts"
import { choiceIn } from "../choice.ts"
import { clean, type Io, UserError } from "../io.ts"
import { open, withMachine } from "../open.ts"
import {
  explainMemory,
  explainPlugins,
  followParts,
  forgetLocal,
  noteAsked,
  setPartsOff,
} from "../part-choice.ts"
import { activeConsent } from "../state.ts"
import type { Machine } from "../sync.ts"
import { catchUp, printNotes, runStep, showNotes, summary } from "./sync.ts"

/** Which parts of the bag this machine syncs. */
export async function partsCommand(
  io: Io,
  [action = "list", name]: string[]
): Promise<number> {
  if (action === "list" && name === undefined) return list(io)
  if ((action !== "on" && action !== "off") || !name)
    throw new UserError("Use: parts on <part>, parts off <part>, parts list")
  const part = partNamed(name)
  await withMachine(io, async (machine) => {
    const { partsOff: isKnown, unknown } = choiceIn(
      (await machine.client.me()).machine
    )
    if (!isKnown)
      throw new UserError("This server cannot switch parts on or off yet.")
    if (unknown.includes(part))
      throw new UserError(
        `This server cannot hold ${PART_NAMES[part].toLowerCase()} yet.`
      )
    await catchUp(io, machine)
    const { partsOff } = choiceIn((await machine.client.me()).machine)
    // First what was chosen before, so that it does not undo this choice.
    const notes = await followParts(machine, partsOff)
    if (action === "on") await switchOn(io, machine, part)
    else await switchOff(io, machine, part)
    printNotes(io, notes)
  })
  return 0
}

/** A part by its id or its full name. */
function partNamed(name: string): BagPart {
  const wanted = name.trim().toLowerCase()
  const part = BAG_PARTS.find(
    (each) => each === wanted || PART_NAMES[each].toLowerCase() === wanted
  )
  if (part) return part
  throw new UserError(
    `"${clean(name)}" is not a part of a bag. The parts are: ${BAG_PARTS.join(", ")}.`
  )
}

async function switchOff(
  io: Io,
  machine: Machine,
  part: BagPart
): Promise<void> {
  const { client, config } = machine
  await client.updateMachine({ partChoice: { part, on: false } })
  noteAsked(config, part)
  const result = await runStep(machine, "sync")
  io.out(
    `${PART_NAMES[part]}: off on this machine. What was written for it was taken back, and your bag stays as it is.`
  )
  io.out(summary(result))
  await showNotes(io, machine.place.state, result.notes)
}

/**
 * Whoever types this sees what is sent and wants it. Without a terminal nobody
 * sees the list, so it is as on the website: the machine only receives.
 */
async function switchOn(
  io: Io,
  machine: Machine,
  part: BagPart
): Promise<void> {
  const { client, config, place } = machine
  if (part === "memory") explainMemory(io)
  if (part === "plugins") explainPlugins(io)
  const shown = io.isTerminal ? await showNew(io, machine, part) : null
  await client.updateMachine({ partChoice: { part, on: true } })
  if (shown) {
    const { ledger, state } = place
    ledger.local = forgetLocal(place, shown, part)
    if (part === "instructions")
      for (const { agent } of await activeAdapters(
        place,
        activeConsent(config)
      ))
        await noteAdoption(place, agent)
    setPartsOff(machine, without(place, part))
    await state.saveLedger(ledger)
    await state.saveConfig(config)
  }
  noteAsked(config, part)
  const result = await runStep(machine, "sync")
  io.out(`${PART_NAMES[part]}: on for this machine.`)
  if (!shown)
    io.out(
      `What was here before stays on this machine until you run: ${CLI_NAME} setup`
    )
  io.out(summary(result))
  await showNotes(io, place.state, result.notes)
}

const without = ({ partsOff }: Place, part: BagPart) =>
  partsOff.filter((each) => each !== part)

/** Lists what of a part is here and not in the bag, and gives its places. */
async function showNew(
  io: Io,
  { place, config }: Machine,
  part: BagPart
): Promise<string[]> {
  const preview = { ...place, isSetup: true, partsOff: without(place, part) }
  const scans = await scanAll(
    await activeAdapters(preview, activeConsent(config)),
    commonSources(preview)
  )
  for (const id of scans.keys()) if (partOf(id) !== part) scans.delete(id)
  const { groups, held } = findChanges(
    { ...place.ledger, local: forgetLocal(place, scans.keys(), part) },
    scans
  )
  const paths = new Set(
    groups.flatMap(({ changes }) =>
      changes.flatMap(({ op, path }) => (op === "put" ? [path] : []))
    )
  )
  io.out(
    paths.size > 0
      ? "This goes to your bag:"
      : "Nothing of it is here that your bag does not have."
  )
  // The file of a plugin has another name than the plugin.
  const names = new Map(
    [...scans.values()].flatMap(({ scan }) =>
      part === "plugins"
        ? [...scan.found.values()].map(({ path, key = path }) => [path, key])
        : []
    ) as [string, string][]
  )
  for (const path of [...paths].sort())
    io.out(`  ${clean(names.get(path) ?? path)}`)
  printNotes(io, held)
  return [...scans.keys()]
}

/** Reads only this machine, so it works without a connection. */
async function list(io: Io): Promise<number> {
  const { place } = await open(io)
  for (const part of BAG_PARTS)
    io.out(`${part}: ${place.partsOff.includes(part) ? "off" : "on"}`)
  io.out(`To change one: ${CLI_NAME} parts on <part> | off <part>`)
  return 0
}
