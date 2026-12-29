import { useQueryClient } from "@tanstack/react-query"
import { Checkbox } from "@workspace/ui/components/checkbox"
import { FieldLabel } from "@workspace/ui/components/field"
import { useId, useState } from "react"
import { toast } from "sonner"
import { ProgressButton } from "@/components/form"
import { FramePanel } from "@/components/reui/frame"
import { Section } from "@/components/security/section"
import { TextLink } from "@/components/text-link"
import { BAG_KEY } from "@/lib/bag-queries"
import { BILLING_PATH } from "@/lib/billing-path"
import { formatDateTime } from "@/lib/format"
import { NO_ANSWER, useAction } from "@/lib/use-action"
import { chooseMachines, type MachineScreen } from "@/server/functions/machines"

/** With more machines than the plan holds: which ones may change the bag. */
export function ChooseMachines({
  machines,
  limit,
}: {
  machines: MachineScreen["machines"]
  limit: number
}) {
  const id = useId()
  const act = useAction()
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [chosen, setChosen] = useState(
    () => new Set(machines.filter((each) => !each.readOnly).map(({ id }) => id))
  )
  const isFull = chosen.size === limit
  const isSame = machines.every(
    (each) => chosen.has(each.id) === !each.readOnly
  )

  const toggle = (machineId: string, checked: boolean) => {
    const next = new Set(chosen)
    if (checked) next.add(machineId)
    else next.delete(machineId)
    setChosen(next)
  }
  const save = async () => {
    setBusy(true)
    const done = await act(chooseMachines({ data: { ids: [...chosen] } }))
    await queryClient.invalidateQueries({ queryKey: BAG_KEY })
    setBusy(false)
    if (done?.answer) return toast.success("Choice saved")
    toast.error("Nothing was changed", {
      description: done
        ? "Your machines changed just now. Look at them again."
        : NO_ANSWER,
    })
  }
  return (
    <Section
      title={<h2>Choose {limit} machines that may change your bag</h2>}
      description={`Your plan has room for ${limit}. The others still receive the bag, and their own changes are not saved.`}
    >
      {machines.map((machine) => (
        <FramePanel key={machine.id} className="p-0">
          <FieldLabel
            htmlFor={`${id}-${machine.id}`}
            className="w-full cursor-pointer px-3 py-2.5 max-md:min-h-11"
          >
            <span className="flex w-full items-center gap-3">
              <Checkbox
                id={`${id}-${machine.id}`}
                checked={chosen.has(machine.id)}
                disabled={busy || (isFull && !chosen.has(machine.id))}
                onCheckedChange={(checked) => toggle(machine.id, checked)}
              />
              <span className="min-w-0 break-words">{machine.name}</span>
              <span className="ms-auto shrink-0 font-normal text-muted-foreground text-xs">
                {machine.lastSyncAt
                  ? formatDateTime(machine.lastSyncAt)
                  : "Not synced yet"}
              </span>
            </span>
          </FieldLabel>
        </FramePanel>
      ))}
      <FramePanel className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <p className="text-muted-foreground text-sm">
          {isFull
            ? "To take another one, first clear one of these."
            : `Choose ${limit - chosen.size} more.`}{" "}
          <TextLink to={BILLING_PATH}>Pro</TextLink> has no limit.
        </p>
        <ProgressButton
          type="button"
          busy={busy}
          disabled={!isFull || isSame}
          onClick={save}
        >
          Save choice
        </ProgressButton>
      </FramePanel>
    </Section>
  )
}
