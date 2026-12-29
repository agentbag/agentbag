import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { Skeleton } from "@workspace/ui/components/skeleton"
import { cn } from "@workspace/ui/lib/utils"
import { ProgressButton } from "@/components/form"
import { Badge } from "@/components/reui/badge"
import { FramePanel } from "@/components/reui/frame"
import {
  Timeline,
  TimelineContent,
  TimelineHeader,
  TimelineIndicator,
  TimelineItem,
  TimelineSeparator,
  TimelineTitle,
} from "@/components/reui/timeline"
import { Section } from "@/components/security/section"
import { bagHistoryQuery } from "@/lib/bag-queries"
import { formatDateTime } from "@/lib/format"
import { onIntent } from "@/lib/on-intent"
import type { BagScreen, VersionSummary } from "@/server/services/bagView"
import { Facts, LoadProblem } from "./parts"
import { readVersionAhead } from "./read-ahead"
import { authorName, kindText, plural } from "./text"

export function History({ screen }: { screen: BagScreen }) {
  const { bag, head, historyDays } = screen
  const query = useInfiniteQuery(bagHistoryQuery(bag.id))
  const { data, error, refetch, hasNextPage, isFetchingNextPage } = query
  const versions = data?.pages.flatMap((page) => page.versions) ?? []
  const oldest = versions.at(-1)
  return (
    <Section
      title={<h2>History</h2>}
      description="Every change, newest first. Any of them can be restored."
    >
      <FramePanel>
        {error && !data && (
          <LoadProblem error={error} what="The history" onRetry={refetch} />
        )}
        {!error && !data && <HistorySkeleton />}
        {data && !oldest && (
          <p className="text-muted-foreground">
            No change in the last {historyDays} days.
          </p>
        )}
        {oldest && (
          // Every point looks the same but the current one, so none is "done".
          <Timeline value={0} render={<ol />}>
            {versions.map((version) => (
              <VersionItem
                key={version.seq}
                version={version}
                bagId={bag.id}
                isCurrent={version.seq === head?.seq}
              />
            ))}
          </Timeline>
        )}
      </FramePanel>
      {(hasNextPage || (oldest && oldest.seq > 1)) && (
        <FramePanel className="flex flex-wrap items-center gap-3 text-muted-foreground">
          {hasNextPage ? (
            <ProgressButton
              type="button"
              variant="outline"
              busy={isFetchingNextPage}
              onClick={() => query.fetchNextPage()}
            >
              Show older
            </ProgressButton>
          ) : (
            `Your plan shows the last ${historyDays} days.`
          )}
          {query.isFetchNextPageError && "That did not load. Try again."}
        </FramePanel>
      )}
    </Section>
  )
}

function VersionItem({
  version,
  bagId,
  isCurrent,
}: {
  version: VersionSummary
  bagId: string
  isCurrent: boolean
}) {
  const { seq, message, conflictCount, fileCount } = version
  const queryClient = useQueryClient()
  return (
    <TimelineItem
      step={seq}
      render={<li />}
      className="group/version last:pb-0"
    >
      <TimelineHeader className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <TimelineTitle>
          <Link
            from="/bag"
            to="."
            search={(prev) => ({ ...prev, version: seq })}
            resetScroll={false}
            preload={false}
            {...onIntent(() => void readVersionAhead(queryClient, bagId, seq))}
            className="rounded-sm underline-offset-4 outline-none after:absolute after:-inset-x-2 after:-top-2 after:bottom-3 after:rounded-md focus-visible:after:ring-3 focus-visible:after:ring-ring/50 group-hover/version:underline"
          >
            Version {seq}
          </Link>
        </TimelineTitle>
        <span className="text-muted-foreground text-sm">
          {kindText(version)}
        </span>
        {isCurrent && <Badge variant="outline">Current</Badge>}
        {conflictCount > 0 && (
          <Badge variant="warning-light">
            {plural(conflictCount, "conflict")}
          </Badge>
        )}
      </TimelineHeader>
      <TimelineIndicator
        className={cn(
          "mt-0.5 border-muted-foreground/40",
          isCurrent && "border-primary bg-primary"
        )}
      />
      <TimelineSeparator className="mt-0.5 bg-border" />
      <TimelineContent className="flex flex-col gap-0.5">
        {message && <p className="break-words">{message}</p>}
        <div className="flex flex-wrap items-center gap-x-2 text-xs">
          <Facts
            facts={[
              ...versionFacts(version),
              ...(fileCount
                ? [{ key: "files", node: plural(fileCount, "file") }]
                : []),
            ]}
          />
        </div>
      </TimelineContent>
    </TimelineItem>
  )
}

export function versionFacts({
  createdAt,
  author,
}: Pick<VersionSummary, "createdAt" | "author">) {
  return [
    {
      key: "time",
      node: (
        <time dateTime={createdAt.toISOString()}>
          {formatDateTime(createdAt)}
        </time>
      ),
    },
    { key: "author", node: authorName(author) },
  ]
}

function HistorySkeleton() {
  return (
    <div
      className="flex flex-col gap-6 ps-8"
      role="status"
      aria-label="Loading"
    >
      {["w-40", "w-52", "w-36"].map((width) => (
        <div key={width} className="flex flex-col gap-1.5">
          <Skeleton className={`h-4 ${width}`} />
          <Skeleton className="h-3 w-56" />
        </div>
      ))}
    </div>
  )
}
