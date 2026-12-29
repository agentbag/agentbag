import { type BagPart, CLI_NAME, PRODUCT_NAME } from "@agentbag/contract"
import { FieldLegend, FieldSet } from "@workspace/ui/components/field"
import { useChoosePart, useSentPartChoices } from "@/lib/machine-queries"
import type { MachineScreen } from "@/server/functions/machines"
import { Command } from "./machine-agents"
import { SWITCH_GRID, SwitchCard } from "./switch-card"

type Machine = MachineScreen["machines"][number]
type Part = Machine["parts"][number]

const WHAT: Record<BagPart, string> = {
  skills: "The skills your agents can use.",
  instructions: "Your personal instructions for the agents.",
  mcp: "The servers your agents connect to, without their secrets.",
  hooks: "Commands your agents run at set moments, and their scripts.",
  memory: `Claude Code's notes on your projects. Switched on here, new notes are sent; the ones already on that machine wait until you run ${CLI_NAME} setup there.`,
  plugins: `The plugins of your bag, which your agents are then asked to download. They are other people's programs. The ones already on that machine wait until you run ${CLI_NAME} parts on plugins there.`,
}

/** Which parts of the bag one machine syncs. */
export function MachineParts({ machine }: { machine: Machine }) {
  const choose = useChoosePart()
  const sent = useSentPartChoices()
  // Its tool has not said yet what it can do.
  if (!machine.lastSyncAt) return null
  const parts = machine.parts.map((part) => {
    const last = sent
      .filter((each) => each.id === machine.id && each.part === part.id)
      .at(-1)
    return last ? { ...part, on: last.on } : part
  })
  return (
    <FieldSet aria-label={`What ${machine.name} syncs`} className="gap-2">
      <FieldLegend variant="label">What this machine syncs</FieldLegend>
      {machine.ignoresParts ? (
        // What it does with memory is known only there, so no switch shows it.
        <p className="text-muted-foreground text-sm">
          The tool on this machine is too old for this choice. It syncs every
          part but plugins, and memory only if you said yes to it there. To
          choose, update it on the machine:{" "}
          <Command>npx {CLI_NAME}@latest sync</Command>
        </p>
      ) : (
        <>
          <div className={SWITCH_GRID}>
            {parts.map((part) => (
              <SwitchCard
                key={part.id}
                title={part.name}
                label={`${part.name} on ${machine.name}`}
                checked={part.on}
                disabled={part.isUnknownThere}
                onChange={(on) => choose({ id: machine.id, part: part.id, on })}
              >
                {part.isUnknownThere ? (
                  <>
                    The tool on this machine is too old for this part. Update it
                    there: <Command>npx {CLI_NAME}@latest sync</Command>
                  </>
                ) : (
                  <>
                    {WHAT[part.id]}
                    {nextOf(part)}
                  </>
                )}
              </SwitchCard>
            ))}
          </div>
          <p className="text-muted-foreground text-sm">
            Switching one off takes what {PRODUCT_NAME} wrote for it off this
            machine. Your bag keeps it.
          </p>
        </>
      )}
    </FieldSet>
  )
}

/** What the machine has still to do about a choice. */
function nextOf({ on, state }: Part): string {
  if (state === null || on === (state === "synced")) return ""
  return on ? " Goes in at the next sync." : " Taken out at the next sync."
}
