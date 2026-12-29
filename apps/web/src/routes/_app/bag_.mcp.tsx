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
import { RUN_KINDS, type RunKind } from "@/lib/mcp-catalog"
import { type McpSearch, mcpScreenQuery } from "@/lib/mcp-queries"
import { pageHead } from "@/lib/page-title"
import { readAhead } from "@/lib/queries"

/** The page's address says what is open, so the back button closes it. */
type Search = {
  bag?: string
  q?: string
  /** How the servers run. */
  kind?: RunKind | undefined
  /** Only those that the bag has. */
  mine?: true | undefined
  server?: string
}

export const Route = createFileRoute("/_app/bag_/mcp")({
  validateSearch: ({ bag, q, kind, mine, server }): Search => ({
    ...(typeof bag === "string" && { bag }),
    // A number in the address arrives as one.
    ...((typeof q === "string" || typeof q === "number") &&
      q !== "" && { q: String(q).slice(0, 200) }),
    // Always named: what is left out here, the router passes on as it came.
    kind:
      typeof kind === "string" && Object.hasOwn(RUN_KINDS, kind)
        ? (kind as RunKind)
        : undefined,
    mine: mine === true || undefined,
    ...(typeof server === "string" && { server }),
  }),
  loaderDeps: ({ search: { bag } }) => ({ bag }),
  loader: ({ context, deps }) =>
    readAhead(context.queryClient, mcpScreenQuery(deps.bag)),
  head: pageHead("MCP servers"),
  component: McpPage,
})

function McpPage() {
  const { bag: slug, q = "", kind, mine = false, server } = Route.useSearch()
  const navigate = Route.useNavigate()
  useLiveBags()
  const { data: screen, error, refetch } = useQuery(mcpScreenQuery(slug))
  const search = useCallback(
    (change: Partial<McpSearch>) =>
      navigate({
        search: ({ q, kind, mine, ...prev }) => {
          const now = { query: q ?? "", kind, inBag: mine === true, ...change }
          return {
            ...prev,
            q: now.query || undefined,
            kind: now.kind,
            mine: now.inBag || undefined,
          }
        },
        // A word is typed letter by letter, a filter is one step back.
        replace: change.query !== undefined,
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
            onChoose={(bag) =>
              navigate({ search: { bag, q: q || undefined, kind } })
            }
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
          <Catalog
            screen={screen}
            search={{ query: q, kind, inBag: mine }}
            onSearch={search}
          />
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
