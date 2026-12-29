import { useQuery } from "@tanstack/react-query"
import { Button } from "@workspace/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet"
import {
  ChevronsUpDownIcon,
  ExternalLinkIcon,
  FileWarningIcon,
  PackageIcon,
} from "lucide-react"
import { useRef, useState } from "react"
import { GROUPS } from "@/components/bag/contents"
import {
  CodeSkeleton,
  Facts,
  LoadProblem,
  useLastShown,
} from "@/components/bag/parts"
import { plural } from "@/components/bag/text"
import { useBagChange } from "@/components/bag/use-bag-change"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { ProgressButton } from "@/components/form"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { Badge } from "@/components/reui/badge"
import {
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import { formatDay } from "@/lib/format"
import { packDetailQuery } from "@/lib/pack-queries"
import type {
  PackDetail,
  PackEntry,
  PackScreen,
} from "@/server/services/packView"
import { AddPack, PackBadges } from "./packs"
import { agentsText, holdsFacts } from "./text"

export function PackSheet({
  screen,
  pack,
  onClose,
}: {
  screen: PackScreen
  pack: PackEntry | undefined
  onClose: () => void
}) {
  const shown = useLastShown(pack)
  const popup = useRef<HTMLDivElement>(null)
  return (
    <Sheet open={pack !== undefined} onOpenChange={(open) => open || onClose()}>
      <SheetContent
        ref={popup}
        // The first button in it would be "Remove".
        initialFocus={popup}
        className="outline-none data-[side=right]:w-full data-[side=right]:sm:max-w-3xl"
      >
        {shown && <PackView key={shown.slug} pack={shown} screen={screen} />}
      </SheetContent>
    </Sheet>
  )
}

type InBag = NonNullable<PackEntry["inBag"]>

function PackView({ pack, screen }: { pack: PackEntry; screen: PackScreen }) {
  const { slug, name, summary, agents, holds, inBag, latestVersion } = pack
  const { bag } = screen
  const { data, error, refetch } = useQuery(packDetailQuery(bag.id, slug))
  return (
    <>
      <SheetHeader className="pr-14">
        <div className="flex flex-wrap items-center gap-2">
          <SheetTitle className="min-w-0 break-words">{name}</SheetTitle>
          <PackBadges pack={pack} />
        </div>
        <SheetDescription>{summary}</SheetDescription>
        <div className="pt-1 text-muted-foreground text-xs">
          <Facts
            facts={[
              ...holdsFacts(holds),
              { key: "agents", node: agentsText(agents) },
              { key: "latest", node: `Latest release ${latestVersion}` },
            ]}
          />
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-3">
          {inBag ? (
            <InBagActions
              pack={pack}
              inBag={inBag}
              screen={screen}
              releases={data?.releases}
            />
          ) : (
            <>
              <AddPack pack={pack} screen={screen} />
              {!pack.canAdd && (
                <span className="text-muted-foreground text-sm">
                  Premium packs come with Pro.
                </span>
              )}
            </>
          )}
          <Button
            variant="ghost"
            nativeButton={false}
            render={
              // Public pages are not part of the signed-in app.
              <a href={`/packs/${slug}`} target="_blank" rel="noopener" />
            }
          >
            Open its page
            <ExternalLinkIcon data-icon="inline-end" />
          </Button>
        </div>
      </SheetHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto [scrollbar-gutter:stable] px-4 pt-1 pb-4">
        {inBag?.held && (
          <Alert variant="warning" role="note">
            <PackageIcon />
            <AlertTitle>Pro has ended</AlertTitle>
            <AlertDescription>
              This pack stays in your bag at release {inBag.version}, its last
              one on Pro. It gets no new releases until you are on Pro again.
            </AlertDescription>
          </Alert>
        )}
        {inBag && inBag.skipped.length > 0 && <Skipped paths={inBag.skipped} />}
        {inBag && inBag.overrides.length > 0 && (
          <Overrides inBag={inBag} screen={screen} />
        )}
        {error && !data && (
          <LoadProblem error={error} what="This pack" onRetry={refetch} />
        )}
        {!error && data === undefined && <CodeSkeleton />}
        {data && (
          <>
            <Contents groups={data.groups} />
            <Releases releases={data.releases} used={inBag?.version} />
          </>
        )}
      </div>
    </>
  )
}

/** The menu's value for a bag that is not pinned. */
const LATEST = ""

function InBagActions({
  pack: { slug, name, tier, canAdd },
  inBag: { pin, version, held },
  screen: { bag, seq },
  releases,
}: {
  pack: PackEntry
  inBag: InBag
  screen: PackScreen
  releases: PackDetail["releases"] | undefined
}) {
  const { change, busy, blocked } = useBagChange(bag.id, seq)
  const [asking, setAsking] = useState(false)
  // Undo cannot bring back a Pro pack on Free, so this is asked first.
  const isFinal = tier === "paid" && !canAdd
  const remove = (undo: boolean) =>
    change({ do: "remove-pack", slug }, { undo })
  const follow = (value: string) => {
    const wanted = value === LATEST ? null : value
    if (wanted === pin) return
    change(
      { do: "add-pack", slug, pin: wanted },
      {
        title: wanted
          ? `Pack pinned to ${wanted}`
          : "Pack follows the latest release",
      }
    )
  }
  return (
    <>
      {!held && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                variant="outline"
                className="max-md:min-h-11"
                disabled={blocked || bag.readOnly || !releases}
              />
            }
          >
            {pin === null ? "Follows the latest" : `Pinned to ${version}`}
            <ChevronsUpDownIcon data-icon="inline-end" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-56">
            <DropdownMenuGroup>
              <DropdownMenuLabel>Release for this bag</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={pin ?? LATEST}
                onValueChange={follow}
              >
                <DropdownMenuRadioItem value={LATEST}>
                  Follow the latest
                </DropdownMenuRadioItem>
                {releases?.map((release) => (
                  <DropdownMenuRadioItem
                    key={release.version}
                    value={release.version}
                    className="tabular-nums"
                  >
                    Pin to {release.version}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <ProgressButton
        type="button"
        variant="outline"
        busy={busy}
        disabled={blocked || bag.readOnly}
        title={bag.readOnly ? "Read-only on your plan" : undefined}
        onClick={() => (isFinal ? setAsking(true) : remove(true))}
      >
        Remove
      </ProgressButton>
      <ConfirmDialog
        open={asking}
        title={`Remove ${name}?`}
        description="Premium packs come with Pro. You cannot put it back while you are on Free."
        confirmLabel="Remove"
        onConfirm={async () => {
          remove(false)
          return null
        }}
        onClose={() => setAsking(false)}
      />
    </>
  )
}

/** Files of the pack whose paths cannot be on one disk with the bag's own. */
function Skipped({ paths }: { paths: string[] }) {
  return (
    <Alert variant="warning" role="note">
      <FileWarningIcon />
      <AlertTitle className="line-clamp-none">
        {plural(paths.length, "file")} left out: the name clashes with one of
        yours
      </AlertTitle>
      <AlertDescription>
        <ul>
          {paths.map((path) => (
            <li key={path} className="break-all font-mono">
              {path}
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  )
}

function Overrides({
  inBag: { overrides },
  screen: { bag, seq },
}: {
  inBag: InBag
  screen: PackScreen
}) {
  return (
    <Frame stacked spacing="sm">
      <FrameHeader>
        <FrameTitle>
          <h3>Changed by you</h3>
        </FrameTitle>
        <FrameDescription>
          Your files stand in the place of the pack's, also after a new release.
        </FrameDescription>
      </FrameHeader>
      {overrides.map((override) => (
        <OverrideRow
          key={override.path}
          override={override}
          bag={bag}
          seq={seq}
        />
      ))}
    </Frame>
  )
}

function OverrideRow({
  override: { path, state },
  bag,
  seq,
}: {
  override: InBag["overrides"][number]
  bag: PackScreen["bag"]
  seq: number
}) {
  const { change, busy, blocked } = useBagChange(bag.id, seq)
  return (
    <FramePanel className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="min-w-0 break-all font-mono text-sm">{path}</span>
        <Badge variant="outline">
          {state === "removed" ? "Removed" : "Changed"}
        </Badge>
      </div>
      <ProgressButton
        type="button"
        variant="outline"
        size="sm"
        busy={busy}
        disabled={blocked || bag.readOnly}
        title={bag.readOnly ? "Read-only on your plan" : undefined}
        onClick={() => change({ do: "use-pack-version", path })}
      >
        Use the pack's version
      </ProgressButton>
    </FramePanel>
  )
}

function Contents({ groups }: { groups: PackDetail["groups"] }) {
  return groups.map(({ kind, items }) => (
    <Frame key={kind} stacked spacing="sm">
      <FrameHeader>
        <FrameTitle className="flex items-center gap-2">
          <h3>{GROUPS[kind].title}</h3>
          <Badge variant="outline" className="tabular-nums">
            {items.length}
          </Badge>
        </FrameTitle>
      </FrameHeader>
      {items.map(({ id, title, description, facts, needs }) => (
        <FramePanel key={id} className="flex flex-col gap-0.5 py-2">
          <span className="break-words font-medium text-sm">
            {title ?? "Rules of this pack"}
          </span>
          {description && (
            <p className="break-words text-muted-foreground text-sm">
              {description}
            </p>
          )}
          {(facts.length > 0 || needs.length > 0) && (
            <div className="text-muted-foreground text-xs">
              <Facts
                facts={[
                  ...facts.map((fact) => ({ key: fact, node: fact })),
                  ...(needs.length > 0
                    ? [{ key: "needs", node: `Needs ${needs.join(", ")}` }]
                    : []),
                ]}
              />
            </div>
          )}
        </FramePanel>
      ))}
    </Frame>
  ))
}

function Releases({
  releases,
  used,
}: {
  releases: PackDetail["releases"]
  used: string | undefined
}) {
  return (
    <Frame stacked spacing="sm">
      <FrameHeader>
        <FrameTitle>
          <h3>Releases</h3>
        </FrameTitle>
      </FrameHeader>
      {releases.map(({ version, changelog, createdAt }, index) => (
        <FramePanel key={version} className="flex flex-col gap-0.5 py-2">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium tabular-nums">{version}</span>
            {index === 0 && <Badge variant="outline">Latest</Badge>}
            {version === used && (
              <Badge variant="success-light">In this bag</Badge>
            )}
            <span className="text-muted-foreground text-xs">
              {formatDay(createdAt)}
            </span>
          </div>
          <p className="whitespace-pre-line break-words text-muted-foreground text-sm">
            {changelog}
          </p>
        </FramePanel>
      ))}
    </Frame>
  )
}
