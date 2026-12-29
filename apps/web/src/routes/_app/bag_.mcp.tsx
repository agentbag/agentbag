import { useQuery } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { InfoIcon } from "lucide-react"
import { useCallback } from "react"
import { BagPicker } from "@/components/bag/bag-picker"
import { LoadProblem } from "@/components/bag/parts"
import { useLiveBags } from "@/components/bag/use-live-bags"
import { Catalog, CatalogSkeleton } from "@/components/mcp/catalog"
import { ServerSheet } from "@/components/mcp/server-sheet"
import { Alert, AlertDescription } from "@/components/reui/alert"
import { PageHeader } from "@/components/shell/app-shell"
import { mcpScreenQuery } from "@/lib/mcp-queries"
import { pageHead } from "@/lib/page-title"
import { readAhead } from "@/lib/queries"

/** The page's address says what is open, so the back button closes it. */
type Search = { bag?: string; q?: string; server?: string }

export const Route = createFileRoute("/_app/bag_/mcp")({
  validateSearch: ({ bag, q, server }): Search => ({
    ...(typeof bag === "string" && { bag }),
    // A number in the address arrives as one.
    ...((typeof q === "string" || typeof q === "number") &&
      q !== "" && { q: String(q).slice(0, 200) }),
    ...(typeof server === "string" && { server }),
  }),
  loaderDeps: ({ search: { bag } }) => ({ bag }),
  loader: ({ context, deps }) =>
    readAhead(context.queryClient, mcpScreenQuery(deps.bag)),
  head: pageHead("MCP servers"),
  component: McpPage,
})

function McpPage() {
  const { bag: slug, q = "", server } = Route.useSearch()
  const navigate = Route.useNavigate()
  useLiveBags()
  const { data: screen, error, refetch } = useQuery(mcpScreenQuery(slug))
  const search = useCallback(
    (query: string) =>
      navigate({
        search: (prev) => ({ ...prev, q: query || undefined }),
        replace: true,
        resetScroll: false,
      }),
    [navigate]
  )
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <PageHeader
          title="MCP servers"
          description="Tools for your agents, added to the bag with one click."
        />
        {screen && screen.bags.length > 1 && (
          <BagPicker
            bag={screen.bag}
            bags={screen.bags}
            onChoose={(bag) => navigate({ search: { bag, q: q || undefined } })}
          />
        )}
      </div>
      {error && !screen && (
        <LoadProblem error={error} what="The catalogue" onRetry={refetch} />
      )}
      {!error && screen === undefined && <CatalogSkeleton />}
      {screen && !screen.catalog && (
        <Alert role="note">
          <InfoIcon />
          <AlertDescription>
            The catalogue of MCP servers is switched off here. You can still add
            a server by hand on the Bag screen.
          </AlertDescription>
        </Alert>
      )}
      {screen?.catalog && (
        <>
          <Alert variant="warning" role="note">
            <InfoIcon />
            <AlertDescription>
              These servers are other people's programs. We do not check them,
              and they run on your machines with your rights.
            </AlertDescription>
          </Alert>
          <Catalog screen={screen} query={q} onSearch={search} />
          <ServerSheet
            screen={screen}
            name={server}
            onClose={() =>
              navigate({
                search: (prev) => ({ ...prev, server: undefined }),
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
