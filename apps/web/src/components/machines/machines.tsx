import { useQueryClient } from "@tanstack/react-query"
import { Button } from "@workspace/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog"
import { Skeleton } from "@workspace/ui/components/skeleton"
import { LaptopIcon, PencilIcon, Trash2Icon } from "lucide-react"
import { type ReactNode, useState } from "react"
import { toast } from "sonner"
import { Facts } from "@/components/bag/parts"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { NameForm } from "@/components/name-form"
import { Badge } from "@/components/reui/badge"
import { FramePanel } from "@/components/reui/frame"
import { Section } from "@/components/security/section"
import { SetupCommand } from "@/components/setup-command"
import { TextLink } from "@/components/text-link"
import { WhileOpen } from "@/components/while-open"
import { BAG_KEY } from "@/lib/bag-queries"
import { BILLING_PATH } from "@/lib/billing-path"
import { formatDateTime, formatSystem } from "@/lib/format"
import { MachineName } from "@/lib/names"
import { NO_ANSWER, useAction } from "@/lib/use-action"
import {
  type MachineScreen,
  removeMachine,
  renameMachine,
} from "@/server/functions/machines"
import { ChooseMachines } from "./choose-machines"
import { MachineAgents, MachineAgentsSkeleton } from "./machine-agents"
import { MachineParts } from "./machine-parts"
import { SkillUpdates } from "./skill-updates"

type Machine = MachineScreen["machines"][number]

export function Machines({
  screen: { machines, limit },
}: {
  screen: MachineScreen
}) {
  const [open, setOpen] = useState<{
    what: "rename" | "remove"
    machine: Machine
  } | null>(null)
  const close = () => setOpen(null)
  const signedIn = machines.filter((machine) => machine.signedIn)
  return (
    <>
      {limit !== null && signedIn.length > limit && (
        <ChooseMachines
          // A choice made elsewhere starts this one again.
          key={signedIn.map(({ id, readOnly }) => `${id}${readOnly}`).join()}
          machines={signedIn}
          limit={limit}
        />
      )}
      <Section
        title={
          <>
            <h2>Your machines</h2>
            <Badge variant="outline" className="tabular-nums">
              {machines.length}
            </Badge>
          </>
        }
        description="Choose the agents that your bag goes into and what each machine syncs, and remove a machine you no longer use."
      >
        {machines.map((machine) => (
          <MachinePanel
            key={machine.id}
            icon={<LaptopIcon />}
            title={
              <>
                <h3 className="min-w-0 break-words">{machine.name}</h3>
                {!machine.signedIn && (
                  <Badge variant="outline">Signed out</Badge>
                )}
                {machine.readOnly && (
                  <Badge variant="warning-light">Read-only</Badge>
                )}
              </>
            }
            meta={<MachineFacts machine={machine} />}
            actions={
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={`Rename ${machine.name}`}
                  onClick={() => setOpen({ what: "rename", machine })}
                >
                  <PencilIcon data-icon="inline-start" />
                  Rename
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={`Remove ${machine.name}`}
                  onClick={() => setOpen({ what: "remove", machine })}
                >
                  <Trash2Icon data-icon="inline-start" />
                  Remove
                </Button>
              </>
            }
          >
            {machine.readOnly && (
              <p className="text-muted-foreground text-sm">
                It receives your bag, and its own changes are not saved.
              </p>
            )}
            <MachineAgents machine={machine} />
            <MachineParts machine={machine} />
          </MachinePanel>
        ))}
      </Section>
      <SkillUpdates />
      <AddMachine
        full={limit !== null && signedIn.length >= limit}
        limit={limit}
      />
      <Dialog
        open={open?.what === "rename"}
        onOpenChange={(next) => !next && close()}
      >
        <DialogContent>
          <WhileOpen open={open?.what === "rename"}>
            {open?.what === "rename" && (
              <RenameMachine machine={open.machine} onDone={close} />
            )}
          </WhileOpen>
        </DialogContent>
      </Dialog>
      <RemoveMachine
        machine={open?.what === "remove" ? open.machine : null}
        onClose={close}
      />
    </>
  )
}

/** One machine: what it is, what can be done with it, and its agents. */
function MachinePanel({
  icon,
  title,
  meta,
  actions,
  children,
}: {
  icon: ReactNode
  title: ReactNode
  meta: ReactNode
  actions: ReactNode
  children: ReactNode
}) {
  return (
    <FramePanel className="flex flex-col gap-3">
      <div className="flex items-start gap-3 max-md:flex-wrap">
        <span className="mt-0.5 text-muted-foreground *:size-4">{icon}</span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 font-medium text-sm">
            {title}
          </div>
          <div className="text-muted-foreground text-xs">{meta}</div>
        </div>
        <div className="flex shrink-0 gap-2 max-md:w-full max-md:*:flex-1">
          {actions}
        </div>
      </div>
      {children}
    </FramePanel>
  )
}

function MachineFacts({ machine }: { machine: Machine }) {
  const { os, cliVersion, lastSyncAt, bag } = machine
  return (
    <Facts
      facts={[
        { key: "os", node: formatSystem(os) },
        ...(bag ? [{ key: "bag", node: `Follows ${bag}` }] : []),
        {
          key: "sync",
          node: lastSyncAt
            ? `Synced ${formatDateTime(lastSyncAt)}`
            : "Not synced yet",
        },
        { key: "tool", node: `Tool ${cliVersion}` },
      ]}
    />
  )
}

/** The command is there on a full plan too: a known machine may come back. */
function AddMachine({ full, limit }: { full: boolean; limit: number | null }) {
  return (
    <Section
      title={<h2>Add a machine</h2>}
      description="Run this on it, then confirm it in your browser."
    >
      <FramePanel className="flex flex-col gap-3">
        <SetupCommand />
        {full && (
          <p className="text-muted-foreground text-sm">
            Your plan has room for {limit} machines, and they are taken. Remove
            one first, or <TextLink to={BILLING_PATH}>get Pro</TextLink> for as
            many as you like.
          </p>
        )}
      </FramePanel>
    </Section>
  )
}

function useRefreshMachines() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: BAG_KEY })
}

function RenameMachine({
  machine: { id, name: current },
  onDone,
}: {
  machine: Machine
  onDone: () => void
}) {
  const act = useAction()
  const refresh = useRefreshMachines()
  return (
    <>
      <DialogHeader>
        <DialogTitle>Rename machine</DialogTitle>
        <DialogDescription>
          Only here: the machine itself keeps its name.
        </DialogDescription>
      </DialogHeader>
      <NameForm
        name={current}
        schema={MachineName}
        submitLabel="Save"
        onSubmit={async (name) => {
          const done = await act(renameMachine({ data: { id, name } }))
          if (!done) return NO_ANSWER
          await refresh()
          if (!done.answer) return "This machine is not there any more."
          onDone()
          return null
        }}
      />
    </>
  )
}

function RemoveMachine({
  machine,
  onClose,
}: {
  machine: Machine | null
  onClose: () => void
}) {
  const act = useAction()
  const refresh = useRefreshMachines()
  return (
    <ConfirmDialog
      open={machine !== null}
      title={`Remove ${machine?.name}?`}
      description="It is signed out at once, and its next sync says so. The files on it stay as they are. To bring it back, run setup on it again."
      confirmLabel="Remove"
      onConfirm={async () => {
        if (!machine) return null
        const done = await act(removeMachine({ data: { id: machine.id } }))
        if (!done) return NO_ANSWER
        await refresh()
        toast.success("Machine removed")
        return null
      }}
      onClose={onClose}
    />
  )
}

export function MachinesSkeleton() {
  return (
    <div role="status" aria-label="Loading">
      <Section
        title={<h2>Your machines</h2>}
        description="Choose the agents that your bag goes into and what each machine syncs, and remove a machine you no longer use."
      >
        {[1, 2].map((each) => (
          <MachinePanel
            key={each}
            icon={<Skeleton />}
            title={<Skeleton className="h-4 w-36" />}
            meta={<Skeleton className="h-3 w-48 max-w-full" />}
            actions={
              <>
                <Skeleton className="h-7 w-20 max-md:h-11" />
                <Skeleton className="h-7 w-20 max-md:h-11" />
              </>
            }
          >
            <MachineAgentsSkeleton />
          </MachinePanel>
        ))}
      </Section>
    </div>
  )
}
