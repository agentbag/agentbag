import { type Agent, BAG_PARTS, type BagPart } from "@agentbag/contract"
import { isInstalled } from "../home.ts"
import type { Ledger } from "../state.ts"
import { applyTo } from "./apply.ts"
import { pluginSources } from "./plugins.ts"
import type {
  Adapter,
  Applied,
  Captured,
  Place,
  ResolvedFiles,
  Scan,
  Source,
} from "./types.ts"

/** Which part of the bag a place holds, by its id in the ledger. */
export function partOf(id: string): BagPart | undefined {
  const [kind] = id.split(":", 1)
  return kind === "scripts" ? "hooks" : BAG_PARTS.find((each) => each === kind)
}

/** What all adapters share: an agent is a list of places. */
export function adapterOf(
  place: Place,
  agent: Agent,
  allSources: () => Promise<Source[]>
): Adapter {
  const root = place.home.agents[agent]
  const sources = async () =>
    [...(await allSources()), ...pluginSources(place, agent)].filter(
      ({ id }) => {
        const part = partOf(id)
        return !part || !place.partsOff.includes(part)
      }
    )
  return {
    agent,
    detect: () => isInstalled(place.home, agent),
    root: () => root,
    sources,
    async capture(): Promise<Captured> {
      const scans = new Map<Source, Scan>()
      for (const source of await sources())
        scans.set(source, await source.scan())
      return { agent, sources: scans }
    },
    async apply(files: ResolvedFiles, ledger: Ledger): Promise<Applied> {
      const applied: Applied = {
        written: [],
        removed: [],
        behind: [],
        notes: [],
      }
      for (const source of await sources())
        await applyTo(source, files, ledger, applied)
      return applied
    },
  }
}
