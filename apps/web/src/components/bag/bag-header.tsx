import { Skeleton } from "@workspace/ui/components/skeleton"
import { Undo2Icon } from "lucide-react"
import { useId } from "react"
import { ProgressButton } from "@/components/form"
import { formatDateTime } from "@/lib/format"
import type { BagScreen } from "@/server/services/bagView"
import { BagMenu } from "./bag-menu"
import { AddMenu } from "./editor/add-menu"
import { Facts } from "./parts"
import { authorName } from "./text"
import { useBagChange } from "./use-bag-change"

export function BagHeader({ screen }: { screen: BagScreen }) {
  const { bag, head } = screen
  return (
    <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-1">
          <h1 className="truncate font-semibold text-xl tracking-tight">
            {bag.name}
          </h1>
          <BagMenu screen={screen} />
        </div>
        <p
          role="status"
          className="flex flex-wrap items-center gap-x-2 text-muted-foreground text-sm"
        >
          {head ? (
            <Facts
              facts={[
                { key: "version", node: `Version ${head.seq}` },
                { key: "time", node: formatDateTime(head.createdAt) },
                { key: "author", node: authorName(head.author) },
              ]}
            />
          ) : (
            "Nothing in it yet"
          )}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {head && <UndoButton screen={screen} headSeq={head.seq} />}
        <AddMenu screen={screen} />
      </div>
    </header>
  )
}

function UndoButton({
  screen: { bag, undo, historyDays },
  headSeq,
}: {
  screen: BagScreen
  headSeq: number
}) {
  const reasonId = useId()
  const { change, busy, blocked, question } = useBagChange(bag.id, headSeq)
  const reason = bag.readOnly
    ? "Read-only on your plan"
    : undo.status === "first"
      ? "Nothing to undo yet"
      : undo.status === "expired"
        ? `Older than ${historyDays} days`
        : null
  return (
    <div className="flex items-center gap-3">
      <ProgressButton
        type="button"
        variant="outline"
        busy={busy}
        disabled={blocked || reason !== null}
        aria-describedby={reason ? reasonId : undefined}
        onClick={() => change({ do: "undo" })}
      >
        <Undo2Icon data-icon="inline-start" />
        Undo
      </ProgressButton>
      {reason && (
        <span id={reasonId} className="text-muted-foreground text-xs">
          {reason}
        </span>
      )}
      {question}
    </div>
  )
}

export function BagHeaderSkeleton() {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
      <div className="flex flex-col gap-0.5">
        {/* As high as the button beside the name. */}
        <Skeleton className="my-1.5 h-5 w-32 max-md:my-3" />
        <Skeleton className="my-0.5 h-4 w-72 max-w-full" />
        {/* On a phone the facts take two lines. */}
        <Skeleton className="my-0.5 h-4 w-28 sm:hidden" />
      </div>
      <div className="flex gap-2">
        <Skeleton className="h-8 w-20 max-md:h-11" />
        <Skeleton className="h-8 w-18 max-md:h-11" />
      </div>
    </div>
  )
}
