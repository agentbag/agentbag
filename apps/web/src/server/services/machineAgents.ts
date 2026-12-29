import { AGENTS } from "@agentbag/contract"
import { agentName } from "./bagContents"
import type { list } from "./machines"

type Installed = Awaited<ReturnType<typeof list>>[number]

/**
 * The agents on a machine that this server knows. A newer tool may have found
 * others, which have no name here yet.
 */
export function agentsOf({ agents, agentsOff, agentReports }: Installed) {
  return AGENTS.filter((id) => agents.includes(id)).map((id) => {
    const report = agentReports?.find(({ agent }) => agent === id)
    return {
      id,
      name: agentName(id),
      /** What the user chose. The machine follows at its next sync. */
      on: !agentsOff.includes(id),
      /** What the tool did last. Known values: `AGENT_STATES`. */
      state: report?.state ?? null,
      writtenAt: report?.writtenAt ? new Date(report.writtenAt) : null,
      sharedWith: AGENTS.filter((each) =>
        report?.sharedWith?.includes(each)
      ).map(agentName),
    }
  })
}
