import { useQuery } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { BagPicker } from "@/components/bag/bag-picker"
import { LoadProblem } from "@/components/bag/parts"
import { useLiveBags } from "@/components/bag/use-live-bags"
import { PackSheet } from "@/components/packs/pack-sheet"
import { Packs, PacksSkeleton } from "@/components/packs/packs"
import { ReadOnlyBag } from "@/components/packs/read-only-bag"
import { PageHeader } from "@/components/shell/app-shell"
import { packScreenQuery } from "@/lib/pack-queries"
import { pageHead } from "@/lib/page-title"
import { readAhead } from "@/lib/queries"

/** The page's address says what is open, so the back button closes it. */
type Search = { bag?: string; pack?: string }

export const Route = createFileRoute("/_app/bag_/packs")({
  validateSearch: ({ bag, pack }): Search => ({
    ...(typeof bag === "string" && { bag }),
    ...(typeof pack === "string" && { pack }),
  }),
  loaderDeps: ({ search: { bag } }) => ({ bag }),
  loader: ({ context, deps }) =>
    readAhead(context.queryClient, packScreenQuery(deps.bag)),
  head: pageHead("Packs"),
  component: PacksPage,
})

function PacksPage() {
  const { bag: slug, pack } = Route.useSearch()
  const navigate = Route.useNavigate()
  useLiveBags()
  const { data: screen, error, refetch } = useQuery(packScreenQuery(slug))
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <PageHeader
          title="Packs"
          description="Ready-made setups for the bag, added with one click."
        />
        {screen && screen.bags.length > 1 && (
          <BagPicker
            bag={screen.bag}
            bags={screen.bags}
            onChoose={(bag) => navigate({ search: { bag } })}
          />
        )}
      </div>
      {error && !screen && (
        <LoadProblem error={error} what="The packs" onRetry={refetch} />
      )}
      {!error && screen === undefined && <PacksSkeleton />}
      {screen && (
        <>
          {screen.bag.readOnly && <ReadOnlyBag />}
          <Packs screen={screen} />
          <PackSheet
            screen={screen}
            pack={screen.packs.find((each) => each.slug === pack)}
            onClose={() =>
              navigate({
                search: (prev) => ({ ...prev, pack: undefined }),
                replace: true,
                resetScroll: false,
              })
            }
          />
        </>
      )}
    </>
  )
}
