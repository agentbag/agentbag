import { useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { ChevronRightIcon, PackageIcon } from "lucide-react"
import type { ReactNode } from "react"
import { ItemRowSkeleton } from "@/components/bag/contents"
import { Facts } from "@/components/bag/parts"
import { plural } from "@/components/bag/text"
import { useBagChange } from "@/components/bag/use-bag-change"
import { ButtonLink } from "@/components/button-link"
import { ProgressButton } from "@/components/form"
import { Badge } from "@/components/reui/badge"
import { FramePanel } from "@/components/reui/frame"
import { Section } from "@/components/security/section"
import { BILLING_PATH } from "@/lib/billing-path"
import { onIntent } from "@/lib/on-intent"
import { packDetailQuery } from "@/lib/pack-queries"
import { readAhead } from "@/lib/queries"
import type { PackEntry, PackScreen } from "@/server/services/packView"
import { holdsFacts, releaseText } from "./text"

const IN_BAG = "Every machine that follows the bag gets these."
const MORE = "Small setups made by us."

export function Packs({ screen }: { screen: PackScreen }) {
  const added = screen.packs
    .filter(({ inBag }) => inBag !== null)
    .sort((a, b) => (a.inBag?.place ?? 0) - (b.inBag?.place ?? 0))
  const others = screen.packs.filter(({ inBag }) => inBag === null)
  return (
    <>
      <Section
        title={<Counted title="In this bag" count={added.length} />}
        description={IN_BAG}
      >
        {added.length === 0 && (
          <FramePanel className="text-muted-foreground text-sm">
            No packs yet. Add one below, and your machines get it on their next
            sync.
          </FramePanel>
        )}
        {added.map((pack) => (
          <PackRow key={pack.slug} pack={pack} bagId={screen.bag.id} />
        ))}
      </Section>
      <Section
        title={<Counted title="More packs" count={others.length} />}
        description={MORE}
      >
        {others.length === 0 && (
          <FramePanel className="text-muted-foreground text-sm">
            {screen.packs.length === 0
              ? "No pack is published yet."
              : "This bag has every pack there is."}
          </FramePanel>
        )}
        {others.map((pack) => (
          <PackRow
            key={pack.slug}
            pack={pack}
            bagId={screen.bag.id}
            action={<AddPack pack={pack} screen={screen} size="sm" />}
          />
        ))}
      </Section>
    </>
  )
}

function Counted({ title, count }: { title: string; count: number }) {
  return (
    <>
      <h2>{title}</h2>
      <Badge variant="outline" className="tabular-nums">
        {count}
      </Badge>
    </>
  )
}

/** Puts the pack into the bag, or leads to Pro when the plan does not hold it. */
export function AddPack({
  pack,
  screen: { bag, seq },
  size,
}: {
  pack: PackEntry
  screen: PackScreen
  size?: "sm"
}) {
  const { change, busy, blocked } = useBagChange(bag.id, seq)
  const variant = size ? "outline" : "default"
  if (!pack.canAdd) {
    return (
      <ButtonLink
        to={BILLING_PATH}
        variant={variant}
        size={size}
        aria-label={`Get Pro to add ${pack.name}`}
      >
        Get Pro
      </ButtonLink>
    )
  }
  return (
    <ProgressButton
      type="button"
      variant={variant}
      size={size}
      busy={busy}
      disabled={blocked || bag.readOnly}
      title={bag.readOnly ? "Read-only on your plan" : undefined}
      aria-label={`Add ${pack.name}`}
      onClick={() => change({ do: "add-pack", slug: pack.slug, pin: null })}
    >
      Add
    </ProgressButton>
  )
}

function PackRow({
  pack,
  bagId,
  action,
}: {
  pack: PackEntry
  bagId: string
  action?: ReactNode
}) {
  const queryClient = useQueryClient()
  const { slug, name, summary, holds, inBag, latestVersion } = pack
  return (
    <FramePanel className="flex min-h-15 items-center gap-3 py-2 transition-colors has-[a:focus-visible]:bg-muted/50 has-[a:hover]:bg-muted/50">
      <span className="text-muted-foreground *:size-4">
        <PackageIcon />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Link
            from="/bag/packs"
            to="."
            search={(prev) => ({ ...prev, pack: slug })}
            resetScroll={false}
            preload={false}
            {...onIntent(() =>
              readAhead(queryClient, packDetailQuery(bagId, slug))
            )}
            // The link covers its row, so all of it can be pressed.
            className="min-w-0 break-words font-medium text-sm outline-none after:absolute after:inset-0 focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"
          >
            {name}
          </Link>
          <PackBadges pack={pack} />
        </div>
        <p className="line-clamp-2 text-muted-foreground text-sm">{summary}</p>
        <div className="text-muted-foreground text-xs">
          <Facts
            facts={[
              ...holdsFacts(holds),
              {
                key: "version",
                node: inBag ? releaseText(inBag) : `Version ${latestVersion}`,
              },
            ]}
          />
        </div>
      </div>
      {action ? (
        // Above the link that covers the row.
        <div className="relative shrink-0">{action}</div>
      ) : (
        <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
      )}
    </FramePanel>
  )
}

export function PackBadges({ pack: { tier, inBag } }: { pack: PackEntry }) {
  const { overrides = [], skipped = [], held = false } = inBag ?? {}
  return (
    <>
      {tier === "paid" ? (
        <Badge variant="invert-light">Premium</Badge>
      ) : (
        <Badge variant="outline">Free</Badge>
      )}
      {held && <Badge variant="warning-light">No new releases</Badge>}
      {overrides.length > 0 && (
        <Badge variant="outline">
          {plural(overrides.length, "file")} changed by you
        </Badge>
      )}
      {skipped.length > 0 && (
        <Badge variant="warning-light">
          {plural(skipped.length, "file")} left out
        </Badge>
      )}
    </>
  )
}

export function PacksSkeleton() {
  return (
    <div className="flex flex-col gap-6" role="status" aria-label="Loading">
      <Section title={<h2>In this bag</h2>} description={IN_BAG}>
        <ItemRowSkeleton />
      </Section>
      <Section title={<h2>More packs</h2>} description={MORE}>
        <ItemRowSkeleton />
      </Section>
    </div>
  )
}
