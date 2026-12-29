import {
  AGENTS,
  BAG_PARTS,
  type BagPart,
  FIRST_PARTS,
} from "@agentbag/contract"
import { followAgents } from "./agent-choice.ts"
import { detectAgents } from "./home.ts"
import { followParts } from "./part-choice.ts"
import { type Config, type Note, partsOffIn } from "./state.ts"
import { isBaseLost, type Machine } from "./sync.ts"

/** What is off on this machine. Not there on a server from before the choice. */
export type Choice = {
  agentsOff: string[] | undefined
  partsOff: string[] | undefined
  /** It is the one that this machine followed last, and not the server's. */
  isOwn: boolean
}

type Row = Omit<Choice, "isOwn"> & { id: string; unknown: BagPart[] }

/**
 * What the user chose about this machine. The server says it, unless what it
 * has may be older than what was followed here: then nothing is taken out for
 * it, and `tellChoice` gives the server the one of this machine.
 */
export async function choiceOf(machine: Machine): Promise<Choice> {
  const { config, client } = machine
  const row = rowIn(await client.me())
  const { agentsOff, partsOff, unknown } = row
  if (isAsHere(config, row) || !(await isServerBehind(machine, row)))
    return { agentsOff, partsOff, isOwn: false }
  return {
    agentsOff: agentsOff && config.off,
    partsOff: partsOff && [...new Set([...partsOffIn(config), ...unknown])],
    isOwn: true,
  }
}

type Me = Awaited<ReturnType<Machine["client"]["me"]>>

/** What the server's answer says is off, for every part this tool knows. */
export function choiceIn({ agentsOff, partsOff, parts }: Me["machine"]) {
  const known: readonly string[] = parts ?? FIRST_PARTS
  const unknown = BAG_PARTS.filter((part) => !known.includes(part))
  return {
    agentsOff,
    // An older server cannot say it of a later part. Without this the part
    // would count as switched on.
    partsOff: partsOff && [...new Set([...partsOff, ...unknown])],
    unknown,
  }
}

const rowIn = ({ machine }: Me): Row => ({
  id: machine.id,
  ...choiceIn(machine),
})

function isAsHere(config: Config, { agentsOff, partsOff }: Row): boolean {
  const here = partsOffIn(config)
  return (
    AGENTS.every(
      (agent) =>
        !agentsOff ||
        !config.consent?.agents[agent] ||
        agentsOff.includes(agent) === config.off.includes(agent)
    ) &&
    BAG_PARTS.every(
      (part) => !partsOff || partsOff.includes(part) === here.includes(part)
    )
  )
}

/**
 * Whether the server went back to a backup, or knows this machine only since it
 * signed in again. What it has of the choices is then not the last of them.
 */
async function isServerBehind(
  machine: Machine,
  { id }: Pick<Row, "id">
): Promise<boolean> {
  const { consent, keepsChoice, followed } = machine.config
  if (!consent) return false
  if (keepsChoice || (followed !== null && followed !== id)) return true
  return isBaseLost(machine)
}

/** Whether a sync has to come before the user's next choice, or undo it. */
export const isSyncDue = async (machine: Machine): Promise<boolean> =>
  isServerBehind(machine, rowIn(await machine.client.me()))

/** Does it. First the parts: an agent gets only those that are on. */
export async function followChoice(
  machine: Machine,
  { agentsOff, partsOff }: Choice
): Promise<Note[]> {
  const notes = await followParts(machine, partsOff)
  return [...notes, ...(await followAgents(machine, agentsOff))]
}

/** Gives the server the choices of this machine, where it has others. */
export async function tellChoice({
  place,
  config,
  client,
}: Machine): Promise<void> {
  const { id, agentsOff, partsOff, unknown } = rowIn(await client.me())
  const agents = await detectAgents(place.home)
  for (const agent of agents) {
    const on = !config.off.includes(agent)
    if (config.consent?.agents[agent] && agentsOff?.includes(agent) === on)
      await client.updateMachine({ agents, agentChoice: { agent, on } })
  }
  for (const part of BAG_PARTS) {
    if (unknown.includes(part)) continue
    const on = !partsOffIn(config).includes(part)
    if (partsOff?.includes(part) === on)
      await client.updateMachine({ partChoice: { part, on } })
  }
  Object.assign(config, { followed: id, keepsChoice: false })
  await place.state.saveConfig(config)
}
