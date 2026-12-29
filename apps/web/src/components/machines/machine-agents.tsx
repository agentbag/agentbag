import { CLI_NAME } from "@agentbag/contract"
import { FieldLegend, FieldSet } from "@workspace/ui/components/field"
import { Skeleton } from "@workspace/ui/components/skeleton"
import type { ReactNode } from "react"
import { formatDateTime } from "@/lib/format"
import { useChooseAgent, useSentChoices } from "@/lib/machine-queries"
import type { MachineScreen } from "@/server/functions/machines"
import { SWITCH_GRID, SwitchCard } from "./switch-card"

type Machine = MachineScreen["machines"][number]
type Agent = Machine["agents"][number]

/** Which agents of one machine the bag goes into. */
export function MachineAgents({ machine }: { machine: Machine }) {
  const choose = useChooseAgent()
  const sent = useSentChoices()
  const agents = machine.agents.map((agent) => {
    const last = sent
      .filter((each) => each.id === machine.id && each.agent === agent.id)
      .at(-1)
    return last ? { ...agent, on: last.on } : agent
  })
  if (agents.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        {machine.lastSyncAt
          ? "No coding agent was found on it at its last sync."
          : "Its coding agents show here after its first sync."}
      </p>
    )
  }
  const note = noteOf(machine)
  return (
    <FieldSet className="gap-2">
      <FieldLegend variant="label">
        Agents<span className="sr-only"> on {machine.name}</span>
      </FieldLegend>
      <div className={SWITCH_GRID}>
        {agents.map((agent) => (
          <SwitchCard
            key={agent.id}
            title={agent.name}
            label={`${agent.name} on ${machine.name}`}
            checked={agent.on && agent.state !== "new"}
            disabled={machine.isOldTool || agent.state === "new"}
            onChange={(on) => choose({ id: machine.id, agent: agent.id, on })}
          >
            {stateOf(agent, machine)}
          </SwitchCard>
        ))}
      </div>
      {note && <p className="text-muted-foreground text-sm">{note}</p>}
    </FieldSet>
  )
}

/** What the tool did with an agent, or will do at the next sync. */
function stateOf(
  { on, state, writtenAt, sharedWith }: Agent,
  { isOldTool }: Machine
): string {
  if (state === "new") return "Found after setup. Run setup there to add it."
  if (isOldTool) return "In sync"
  if (on && state !== "synced") return "Goes in at the next sync"
  if (on) return writtenAt ? `Written ${formatDateTime(writtenAt)}` : "In sync"
  if (state !== "off") return "Taken out at the next sync"
  return sharedWith.length > 0
    ? `Off. Still sees the skills of ${sharedWith.join(", ")}.`
    : "Off"
}

/** What the user has to know before a choice can arrive on the machine. */
function noteOf({ agents, isOldTool, signedIn }: Machine): ReactNode {
  if (isOldTool)
    return (
      <>
        The tool on this machine is too old for this choice. Update it there:{" "}
        <Command>npx {CLI_NAME}@latest sync</Command>
      </>
    )
  if (!signedIn) return "It follows your choice once it is signed in again."
  // The agents' own hooks start a sync, so without one nothing does.
  const isIdle =
    agents.some(({ state }) => state === "off") &&
    agents.every(({ state }) => state !== "synced")
  if (!isIdle) return null
  return (
    <>
      No agent starts a sync there now. After you switch one on, run{" "}
      <Command>npx {CLI_NAME} sync</Command> on it.
    </>
  )
}

export function Command({ children }: { children: ReactNode }) {
  return (
    <code className="wrap-anywhere font-mono text-foreground text-xs">
      {children}
    </code>
  )
}

export function MachineAgentsSkeleton() {
  return (
    <div className="flex flex-col gap-2">
      <Skeleton className="h-5 w-14" />
      <div className={SWITCH_GRID}>
        <Skeleton className="h-15 w-full" />
        <Skeleton className="h-15 w-full" />
      </div>
    </div>
  )
}
