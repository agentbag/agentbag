import { useQueries, useQuery } from "@tanstack/react-query"
import { Button } from "@workspace/ui/components/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@workspace/ui/components/collapsible"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet"
import { Skeleton } from "@workspace/ui/components/skeleton"
import { ChevronRightIcon, GitCompareIcon, PackageIcon } from "lucide-react"
import { useState } from "react"
import { ProgressButton } from "@/components/form"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { Badge } from "@/components/reui/badge"
import {
  Frame,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import { bagVersionQuery } from "@/lib/bag-queries"
import type { BagScreen, VersionDetail } from "@/server/services/bagView"
import { FileChangeView } from "./file-change"
import { versionFacts } from "./history"
import { CodeSkeleton, Facts, LoadProblem, useLastShown } from "./parts"
import { firstChanges, MOST_OPEN } from "./read-ahead"
import { kindText, plural } from "./text"
import { useBagChange } from "./use-bag-change"

/** The first sync of a big setup has many files. */
const FIRST_FILES = 100

export function VersionSheet({
  screen,
  seq,
  onClose,
}: {
  screen: BagScreen
  seq: number | undefined
  onClose: () => void
}) {
  const shown = useLastShown(seq)
  return (
    <Sheet open={seq !== undefined} onOpenChange={(open) => open || onClose()}>
      <SheetContent className="data-[side=right]:w-full data-[side=right]:sm:max-w-3xl">
        {shown && <VersionView key={shown} seq={shown} screen={screen} />}
      </SheetContent>
    </Sheet>
  )
}

function VersionView({ seq, screen }: { seq: number; screen: BagScreen }) {
  const { bag } = screen
  const headSeq = screen.head?.seq ?? 0
  const { data, error, refetch } = useQuery(bagVersionQuery(bag.id, seq))
  // Shown together: one that came later would push down those below it.
  const waitsForChanges = useQueries({
    queries: data ? firstChanges(bag.id, seq, data) : [],
    combine: (changes) => changes.some(({ isPending }) => isPending),
  })
  const { change, busy, blocked, question } = useBagChange(bag.id, headSeq)
  return (
    <>
      <SheetHeader className="pr-14">
        <SheetTitle>Version {seq}</SheetTitle>
        <SheetDescription>
          {data
            ? (data.message ?? kindText(data))
            : data === null
              ? "This version is not in your history."
              : error
                ? "It did not load."
                : "Loading"}
        </SheetDescription>
        {data === undefined && !error && (
          // The room of the facts and of the button that come.
          <div className="flex flex-col gap-0.5" aria-hidden="true">
            <Skeleton className="my-0.5 h-3 w-48" />
            <Skeleton className="mt-3 h-8 w-36 max-md:h-11" />
          </div>
        )}
        {data && (
          <>
            <div className="flex flex-wrap items-center gap-x-2 text-muted-foreground text-xs">
              <Facts facts={versionFacts(data)} />
            </div>
            <div className="flex flex-wrap items-center gap-3 pt-3">
              <ProgressButton
                type="button"
                busy={busy}
                disabled={blocked || data.isCurrent || bag.readOnly}
                onClick={() => change({ do: "restore", seq })}
              >
                Restore this version
              </ProgressButton>
              {(bag.readOnly || data.isCurrent) && (
                <span className="text-muted-foreground text-xs">
                  {bag.readOnly
                    ? "Read-only on your plan"
                    : "The bag is like this now"}
                </span>
              )}
              {question}
            </div>
          </>
        )}
      </SheetHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto [scrollbar-gutter:stable] px-4 pb-4">
        {error && !data && (
          <LoadProblem error={error} what="This version" onRetry={refetch} />
        )}
        {((!error && data === undefined) || waitsForChanges) && (
          <CodeSkeleton />
        )}
        {data && !waitsForChanges && (
          <VersionBody bag={bag} headSeq={headSeq} seq={seq} version={data} />
        )}
      </div>
    </>
  )
}

type Place = { bag: BagScreen["bag"]; headSeq: number; seq: number }

function VersionBody({
  version: { conflicts, packs, files, parentKept },
  ...place
}: Place & { version: VersionDetail }) {
  const [all, setAll] = useState(false)
  const shown = all ? files : files.slice(0, FIRST_FILES)
  return (
    <>
      {conflicts.map((conflict) => (
        <Conflict key={conflict.path} conflict={conflict} {...place} />
      ))}
      {packs.length > 0 && (
        <Frame stacked spacing="sm">
          {packs.map((text) => (
            <FramePanel key={text} className="flex items-center gap-2">
              <PackageIcon className="size-4 text-muted-foreground" />
              {text}
            </FramePanel>
          ))}
        </Frame>
      )}
      {files.length > 0 && (
        <Frame stacked spacing="sm">
          <FrameHeader>
            <FrameTitle>
              <h3>{plural(files.length, "file")} changed</h3>
            </FrameTitle>
          </FrameHeader>
          {shown.map((file) => (
            <ChangedFile
              key={file.path}
              file={file}
              startsOpen={files.length <= MOST_OPEN}
              {...place}
            />
          ))}
          {shown.length < files.length && (
            <FramePanel>
              <Button
                type="button"
                variant="outline"
                onClick={() => setAll(true)}
              >
                Show all {files.length}
              </Button>
            </FramePanel>
          )}
        </Frame>
      )}
      {files.length === 0 && packs.length === 0 && (
        <p className="text-muted-foreground">
          {!parentKept
            ? "The version before this one is no longer kept."
            : conflicts.length > 0
              ? "The bag kept its files. What arrived is above."
              : "This version holds the same as the one before it."}
        </p>
      )}
    </>
  )
}

const STATUS = {
  added: { text: "Added", variant: "success-light" },
  changed: { text: "Changed", variant: "outline" },
  removed: { text: "Removed", variant: "destructive-light" },
} as const

function ChangedFile({
  file: { path, status, restore },
  startsOpen,
  bag,
  headSeq,
  seq,
}: Place & { file: VersionDetail["files"][number]; startsOpen: boolean }) {
  const { change, busy, blocked } = useBagChange(bag.id, headSeq)
  const { text, variant } = STATUS[status]
  return (
    <FramePanel className="p-0">
      <Collapsible defaultOpen={startsOpen}>
        <CollapsibleTrigger className="group/file flex w-full items-center gap-2 px-3 py-2 text-start outline-none transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset">
          <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground group-data-panel-open/file:rotate-90" />
          <span className="min-w-0 flex-1 break-all font-mono text-sm">
            {path}
          </span>
          <Badge variant={variant}>{text}</Badge>
        </CollapsibleTrigger>
        <CollapsibleContent className="border-t">
          <FileChangeView
            bagId={bag.id}
            seq={seq}
            path={path}
            compare="parent"
          />
          <div className="flex flex-wrap items-center gap-3 border-t px-3 py-2">
            <ProgressButton
              type="button"
              variant="outline"
              size="sm"
              busy={busy}
              disabled={
                blocked || bag.readOnly || restore.status !== "possible"
              }
              onClick={() =>
                restore.status === "possible" &&
                change({
                  do: "restore-file",
                  seq: restore.seq,
                  path,
                  from: "version",
                })
              }
            >
              {status === "removed"
                ? "Bring this file back"
                : "Restore this file"}
            </ProgressButton>
            <span className="text-muted-foreground text-xs">
              {bag.readOnly
                ? "Read-only on your plan"
                : restore.status === "current"
                  ? status === "removed"
                    ? "It is back already"
                    : "The bag has this file like this now"
                  : restore.status === "expired" &&
                    "What it held is past your history"}
            </span>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </FramePanel>
  )
}

/** Two machines changed one file differently: what was kept, and the other. */
function Conflict({
  conflict: { path, winner, keptIsFile, replacedIsFile, restored },
  bag,
  headSeq,
  seq,
}: Place & { conflict: VersionDetail["conflicts"][number] }) {
  const { change, busy, blocked } = useBagChange(bag.id, headSeq)
  const kept =
    winner === "incoming"
      ? "The newer change was kept."
      : keptIsFile
        ? "What the bag had was kept."
        : "The bag's side was kept."
  return (
    <Frame stacked spacing="sm">
      <FramePanel>
        <Alert variant="warning" role="note">
          <GitCompareIcon />
          <AlertTitle className="line-clamp-none break-all">
            <h3>Conflict in {path}</h3>
          </AlertTitle>
          <AlertDescription>
            <p>
              Two machines changed this file differently. {kept}{" "}
              {replacedIsFile
                ? "Restoring the other one makes this change:"
                : "The other one had no such file."}
            </p>
          </AlertDescription>
        </Alert>
      </FramePanel>
      <FramePanel className="p-0">
        <FileChangeView
          bagId={bag.id}
          seq={seq}
          path={path}
          compare="replaced"
        />
        <div className="flex flex-wrap items-center gap-3 border-t px-3 py-2">
          <ProgressButton
            type="button"
            variant="outline"
            size="sm"
            busy={busy}
            disabled={blocked || bag.readOnly || restored}
            onClick={() =>
              change({ do: "restore-file", seq, path, from: "replaced" })
            }
          >
            Restore the other one
          </ProgressButton>
          <span className="text-muted-foreground text-xs">
            {bag.readOnly
              ? "Read-only on your plan"
              : restored && "The bag has the other one now"}
          </span>
        </div>
      </FramePanel>
    </Frame>
  )
}
