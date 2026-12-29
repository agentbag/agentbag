import { AGENTS, type Agent } from "@agentbag/contract"
import { isInstalled } from "../home.ts"
import type { Config } from "../state.ts"
import { claude } from "./claude.ts"
import { codex } from "./codex.ts"
import { copilot } from "./copilot.ts"
import { hookScripts } from "./folders.ts"
import { other } from "./others.ts"
import type { Adapter, Place, Source } from "./types.ts"

/** The places of the parts that are on for this machine. */
export function adapterFor(place: Place, agent: Agent): Adapter {
  if (agent === "claude") return claude(place)
  if (agent === "codex") return codex(place)
  return agent === "copilot" ? copilot(place) : other(place, agent)
}

/**
 * The agents to sync: on this machine now, and agreed to at setup with the
 * folder that they use now.
 */
export async function activeAdapters(
  place: Place,
  consent: Config["consent"]
): Promise<Adapter[]> {
  const active: Agent[] = []
  for (const agent of AGENTS) {
    if (consent?.agents[agent] !== place.home.agents[agent]) continue
    if (await isInstalled(place.home, agent)) active.push(agent)
  }
  return active.map((agent) => adapterFor({ ...place, peers: active }, agent))
}

/** The places that belong to no agent. */
export function commonSources(place: Place): Source[] {
  return place.partsOff.includes("hooks") ? [] : [hookScripts(place)]
}
