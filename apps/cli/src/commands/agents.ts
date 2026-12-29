import { AGENTS, type Agent, CLI_NAME } from "@agentbag/contract"
import { sharedWith } from "../agent-choice.ts"
import { AGENT_NAMES, detectAgents } from "../home.ts"
import { clean, type Io, UserError } from "../io.ts"
import { open, withMachine } from "../open.ts"
import { catchUp, runStep, showNotes, summary } from "./sync.ts"

/** Which agents of this machine the bag goes into. */
export async function agentsCommand(
  io: Io,
  [action = "list", name]: string[]
): Promise<number> {
  if (action === "list" && name === undefined) return list(io)
  if ((action !== "on" && action !== "off") || !name)
    throw new UserError("Use: agents on <name>, agents off <name>, agents list")
  return choose(io, agentNamed(name), action === "on")
}

/** An agent by its id or its full name. */
function agentNamed(name: string): Agent {
  const wanted = name.trim().toLowerCase()
  const agent = AGENTS.find(
    (each) => each === wanted || AGENT_NAMES[each].toLowerCase() === wanted
  )
  if (agent) return agent
  throw new UserError(
    `"${clean(name)}" is not an agent this version knows. It knows: ${AGENTS.join(", ")}.`
  )
}

async function choose(io: Io, agent: Agent, on: boolean): Promise<number> {
  const title = AGENT_NAMES[agent]
  await withMachine(io, async (machine) => {
    const { place, config, client } = machine
    const agents = await detectAgents(place.home)
    if (!agents.includes(agent))
      throw new UserError(`${title} was not found on this machine.`)
    if (config.consent?.agents[agent] !== place.home.agents[agent])
      throw new UserError(
        `${title} is not part of the setup here. Run ${CLI_NAME} setup to add it.`
      )
    if (!(await client.me()).machine.agentsOff)
      throw new UserError("This server cannot switch agents on or off yet.")
    await catchUp(io, machine)
    await client.updateMachine({ agents, agentChoice: { agent, on } })
    const result = await runStep(machine, "sync")
    io.out(
      on
        ? `${title} is on: your bag goes into it on this machine.`
        : `${title} is off on this machine. What was written for it was taken back.`
    )
    const sharing = on ? [] : await sharedWith(place, config, agent)
    if (sharing.length > 0)
      io.out(
        `It still sees the skills that it shares with ${namesOf(sharing)}.`
      )
    io.out(summary(result))
    await showNotes(io, place.state, result.notes)
  })
  return 0
}

const namesOf = (agents: Agent[]) =>
  agents.map((agent) => AGENT_NAMES[agent]).join(", ")

/** Reads only this machine, so it works without a connection. */
async function list(io: Io): Promise<number> {
  const { place, config } = await open(io)
  const agents = await detectAgents(place.home)
  if (agents.length === 0) io.out("No agent was found on this machine.")
  for (const agent of agents) {
    const isSetUp = config.consent?.agents[agent] === place.home.agents[agent]
    const at = place.ledger.writtenAt[agent]
    const state = !isSetUp
      ? `not set up. Run ${CLI_NAME} setup to add it`
      : config.off.includes(agent)
        ? "off"
        : `on${at ? `, last written ${at.slice(0, 16).replace("T", " ")} UTC` : ""}`
    io.out(`${agent} (${AGENT_NAMES[agent]}): ${state}`)
  }
  return 0
}
