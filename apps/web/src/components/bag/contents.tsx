import { useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { Button } from "@workspace/ui/components/button"
import { Skeleton } from "@workspace/ui/components/skeleton"
import { ChevronRightIcon, FileWarningIcon, LaptopIcon } from "lucide-react"
import { useState } from "react"
import { ButtonLink } from "@/components/button-link"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { Badge } from "@/components/reui/badge"
import { FramePanel } from "@/components/reui/frame"
import { ClauseSkeleton, Row, Section } from "@/components/security/section"
import { formatDateTime, formatSystem } from "@/lib/format"
import { onIntent } from "@/lib/on-intent"
import type { Group, Item } from "@/server/services/bagContents"
import type { BagScreen } from "@/server/services/bagView"
import { GROUPS, type ShownGroup, shownGroups } from "./groups"
import { Facts } from "./parts"
import { firstFile, readFileAhead } from "./read-ahead"
import { SectionBar } from "./section-bar"
import { plural } from "./text"

export function Contents({
  screen,
  section,
}: {
  screen: BagScreen
  /** The part from the page's address. Without one, the start of each. */
  section: Group["kind"] | undefined
}) {
  const { groups, machines, skipped } = screen
  // Another part starts without the words that narrowed the one before.
  const [filter, setFilter] = useState({ section, text: "" })
  if (filter.section !== section) setFilter({ section, text: "" })
  const text = filter.section === section ? filter.text : ""
  const shown = shownGroups(groups, { section, text })
  const isAll = section === undefined && text.trim() === ""
  return (
    <>
      {skipped.length > 0 && (
        <Skipped files={skipped} count={screen.skippedCount} />
      )}
      {(groups.length > 0 || section) && (
        <SectionBar
          groups={groups}
          section={section}
          text={text}
          onText={(text) => setFilter({ section, text })}
        />
      )}
      {groups.length === 0 && !section && (
        <Section title={<h2>Contents</h2>} description="What this bag holds.">
          <FramePanel className="text-muted-foreground">
            This bag is empty. What your machines sync appears here.
          </FramePanel>
        </Section>
      )}
      {shown.length === 0 && (groups.length > 0 || section) && (
        <NothingShown
          section={section}
          text={text}
          onClear={() => setFilter({ section, text: "" })}
        />
      )}
      {shown.map((group) => (
        <Part
          key={group.kind}
          group={group}
          bagId={screen.bag.id}
          isStart={isAll}
          isNarrow={text.trim() !== ""}
        />
      ))}
      {isAll && machines.length > 0 && <Machines machines={machines} />}
    </>
  )
}

/** One part of the bag with the items of it that are shown. */
function Part({
  group: { kind, items, total, shown },
  bagId,
  isStart,
  isNarrow,
}: {
  group: ShownGroup
  bagId: string
  /** The rest is one click away. */
  isStart: boolean
  isNarrow: boolean
}) {
  const { title, description, icon: Icon } = GROUPS[kind]
  const notSent = total - items.length
  return (
    <Section
      title={
        <>
          <h2>{title}</h2>
          <Badge variant="outline" className="tabular-nums">
            {(isNarrow ? shown.length : total).toLocaleString("en")}
          </Badge>
        </>
      }
      description={description}
    >
      {shown.map((item) => (
        <ItemRow key={item.id} item={item} bagId={bagId} icon={<Icon />} />
      ))}
      {isStart && total > shown.length ? (
        <FramePanel className="flex justify-center py-2">
          <ButtonLink
            from="/bag"
            to="."
            search={(prev) => ({ ...prev, section: kind })}
            preload={false}
            variant="outline"
            size="sm"
          >
            Show all {total.toLocaleString("en")}
            <span className="sr-only"> in {title}</span>
          </ButtonLink>
        </FramePanel>
      ) : (
        notSent > 0 && (
          <FramePanel className="text-muted-foreground">
            and {notSent.toLocaleString("en")} more
            {isNarrow && ", which the filter does not look at"}
          </FramePanel>
        )
      )}
    </Section>
  )
}

function NothingShown({
  section,
  text,
  onClear,
}: {
  section: Group["kind"] | undefined
  text: string
  onClear: () => void
}) {
  const isNarrow = text.trim() !== ""
  return (
    <Section
      title={<h2>{section ? GROUPS[section].title : "Results"}</h2>}
      description={
        section ? GROUPS[section].description : "From every part of the bag."
      }
    >
      <FramePanel className="flex flex-wrap items-center justify-between gap-3 text-muted-foreground text-sm">
        {isNarrow
          ? "Nothing here has this name."
          : "The bag has nothing of this kind."}
        {isNarrow && (
          <Button type="button" variant="outline" size="sm" onClick={onClear}>
            Clear filter
          </Button>
        )}
      </FramePanel>
    </Section>
  )
}

/** Files of packs whose paths cannot be on one disk with the bag's own. */
function Skipped({
  files,
  count,
}: {
  files: BagScreen["skipped"]
  count: number
}) {
  return (
    <Alert variant="warning" role="note">
      <FileWarningIcon />
      <AlertTitle>
        {plural(count, "pack file")} left out: the name clashes with another
        file
      </AlertTitle>
      <AlertDescription>
        <ul>
          {files.map(({ path, pack }) => (
            <li key={`${pack} ${path}`} className="break-all">
              <code className="font-mono">{path}</code> from {pack}
            </li>
          ))}
          {count > files.length && <li>and {count - files.length} more</li>}
        </ul>
      </AlertDescription>
    </Alert>
  )
}

/** Where an item comes from, and whether the bag changed the pack's version. */
export function originOf({ pack, change }: Item) {
  return {
    from: pack ? `From ${pack}` : "Yours",
    change: change && CHANGES[change],
  }
}

const CHANGES = { changed: "Changed by you", removed: "Removed by you" }

export function ItemFacts({ item }: { item: Item }) {
  const { fileCount, facts, needs } = item
  return (
    <Facts
      facts={[
        { key: "origin", node: originOf(item).from },
        ...facts.map((fact) => ({ key: fact, node: fact })),
        ...(fileCount > 1
          ? [{ key: "files", node: plural(fileCount, "file") }]
          : []),
        ...(needs.length > 0
          ? [{ key: "needs", node: <Needs names={needs} /> }]
          : []),
      ]}
    />
  )
}

/** The variables of a server that the user sets on each machine. */
function Needs({ names }: { names: string[] }) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1">
      Needs
      {names.map((name) => (
        <Badge
          key={name}
          variant="outline"
          className="h-auto max-w-full shrink whitespace-normal break-all font-mono"
        >
          {name}
        </Badge>
      ))}
    </span>
  )
}

function ItemRow({
  item,
  bagId,
  icon,
}: {
  item: Item
  bagId: string
  icon: React.ReactNode
}) {
  const queryClient = useQueryClient()
  const { change } = originOf(item)
  return (
    <FramePanel className="flex min-h-15 items-center gap-3 py-2 transition-colors has-[a:focus-visible]:bg-muted/50 has-[a:hover]:bg-muted/50">
      <span className="text-muted-foreground *:size-4">{icon}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Link
            from="/bag"
            to="."
            search={(prev) => ({ ...prev, item: item.id })}
            resetScroll={false}
            preload={false}
            {...onIntent(() =>
              readFileAhead(queryClient, bagId, firstFile(item))
            )}
            // The link covers its row, so all of it can be pressed.
            className="min-w-0 scroll-mt-28 break-words font-medium text-sm outline-none after:absolute after:inset-0 focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"
          >
            {item.title}
          </Link>
          {change && <Badge variant="outline">{change}</Badge>}
        </div>
        {item.description && (
          <p className="line-clamp-2 text-muted-foreground text-sm">
            {item.description}
          </p>
        )}
        {item.code && (
          <code className="truncate font-mono text-muted-foreground text-xs">
            {item.code}
          </code>
        )}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
          <ItemFacts item={item} />
        </div>
      </div>
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
    </FramePanel>
  )
}

function Machines({ machines }: { machines: BagScreen["machines"] }) {
  return (
    <Section
      title={
        <>
          <h2>Machines</h2>
          <Badge variant="outline" className="tabular-nums">
            {machines.length}
          </Badge>
        </>
      }
      description="Where this bag is installed."
    >
      {machines.map((machine) => (
        <Row
          key={machine.id}
          icon={<LaptopIcon />}
          title={
            <>
              <span className="min-w-0 break-words">{machine.name}</span>
              {machine.readOnly && <Badge variant="outline">Read-only</Badge>}
            </>
          }
          meta={
            <Facts
              facts={[
                { key: "os", node: formatSystem(machine.os) },
                {
                  key: "sync",
                  node: machine.lastSyncAt
                    ? `Synced ${formatDateTime(machine.lastSyncAt)}`
                    : "Not synced yet",
                },
              ]}
            />
          }
        />
      ))}
    </Section>
  )
}

/** One item of the bag or one pack: a name, what it is for, and facts. */
export function ItemRowSkeleton() {
  return (
    <FramePanel className="flex min-h-15 items-center gap-3 py-2">
      <Skeleton className="size-4" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <Skeleton className="my-0.5 h-4 w-36" />
        <Skeleton className="my-0.5 h-4 w-80 max-w-full" />
        <Skeleton className="my-0.5 h-3 w-24" />
      </div>
    </FramePanel>
  )
}

export function ContentsSkeleton() {
  return (
    <div className="flex flex-col gap-6" role="status" aria-label="Loading">
      {/* The two tabs. */}
      <Skeleton className="h-8 w-40 max-md:h-12.5" />
      {/* The bar with the parts of the bag, and its line. */}
      <div className="-mx-4 flex flex-col gap-2 border-b px-4 py-2 md:mx-0 md:px-0">
        <Skeleton className="h-8 w-80 max-w-full max-md:h-11" />
        <Skeleton className="h-8 w-full max-md:h-11" />
      </div>
      {["skills", "servers"].map((group) => (
        <Section
          key={group}
          title={<Skeleton className="h-5 w-24" />}
          description={<ClauseSkeleton />}
        >
          <ItemRowSkeleton />
          <ItemRowSkeleton />
        </Section>
      ))}
    </div>
  )
}
