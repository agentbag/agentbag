import { useInfiniteQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { Button } from "@workspace/ui/components/button"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@workspace/ui/components/input-group"
import { CheckIcon, FolderGit2Icon, SearchIcon } from "lucide-react"
import { useEffect, useState } from "react"
import { ItemRowSkeleton } from "@/components/bag/contents"
import { Facts, LoadProblem } from "@/components/bag/parts"
import { ButtonAnchor } from "@/components/button-link"
import { ChoiceMenu } from "@/components/choice-menu"
import { ProgressButton } from "@/components/form"
import { Badge } from "@/components/reui/badge"
import { FramePanel } from "@/components/reui/frame"
import { Section } from "@/components/security/section"
import { TextLink } from "@/components/text-link"
import { formatDay } from "@/lib/format"
import { RUN_KINDS, type RunKind } from "@/lib/mcp-catalog"
import { type McpSearch, mcpSearchQuery } from "@/lib/mcp-queries"
import type { CatalogRow, McpScreen } from "@/server/services/mcpCatalogView"
import { ServerPicture } from "./server-picture"

/** After the last key, so that a word is one search. */
const PAUSE = 250

const KINDS = (Object.keys(RUN_KINDS) as RunKind[]).map((value) => ({
  value,
  label: RUN_KINDS[value],
}))

export function Catalog({
  screen,
  search,
  onSearch,
}: {
  screen: McpScreen
  search: McpSearch
  /** `search` is new in each render, so only what changes is given. */
  onSearch: (change: Partial<McpSearch>) => void
}) {
  const { bag, catalog } = screen
  const { query, kind, inBag } = search
  const isNarrow = query !== "" || kind !== undefined || inBag
  const list = useInfiniteQuery(mcpSearchQuery(bag.id, search))
  const { data, error, refetch, hasNextPage, fetchNextPage } = list
  const servers = data?.pages.flatMap((page) => page.servers)
  const byHand = (label: string) => (
    <TextLink to="/bag" search={{ bag: bag.slug, add: "mcp" }}>
      {label}
    </TextLink>
  )
  if (catalog?.isEmpty) {
    return (
      <Section title={<h2>Catalogue</h2>} description="Not here yet.">
        <FramePanel className="text-muted-foreground text-sm">
          The list is being copied from the MCP Registry, which takes some
          minutes. {byHand("Add one by hand")} in the meantime.
        </FramePanel>
      </Section>
    )
  }
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <SearchField query={query} onSearch={onSearch} />
        <ChoiceMenu
          name="Kind"
          all="All kinds"
          options={KINDS}
          value={kind ?? null}
          onChange={(next) => onSearch({ kind: next ?? undefined })}
        />
        <Button
          type="button"
          variant={inBag ? "secondary" : "outline"}
          className="max-md:min-h-11"
          aria-pressed={inBag}
          onClick={() => onSearch({ inBag: !inBag })}
        >
          {inBag && <CheckIcon data-icon="inline-start" />}
          In your bag
        </Button>
      </div>
      <Section
        title={<h2>{isNarrow ? "Results" : "Catalogue"}</h2>}
        description={
          catalog?.upTo
            ? `From the MCP Registry, as of ${formatDay(catalog.upTo)}.`
            : "From the MCP Registry."
        }
      >
        {error && !servers && (
          <LoadProblem error={error} what="The catalogue" onRetry={refetch} />
        )}
        {!error && !servers && <RowsSkeleton />}
        {inBag && catalog?.isUpdating && (
          <FramePanel role="status" className="text-muted-foreground text-sm">
            The list is being updated from the MCP Registry, which takes some
            minutes. Until then servers of your bag may be missing here.
          </FramePanel>
        )}
        {servers?.length === 0 && (
          <FramePanel className="flex flex-wrap items-center justify-between gap-3 text-muted-foreground text-sm">
            <p>
              {inBag ? (
                catalog?.isUpdating ? (
                  "No server of this bag is found yet."
                ) : (
                  "This bag has no such server of the catalogue."
                )
              ) : (
                <>
                  No server has all of these words{kind && " and runs this way"}
                  . Try fewer, or {byHand("add it by hand")}.
                </>
              )}
            </p>
            {(kind || inBag) && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onSearch({ kind: undefined, inBag: false })}
              >
                Clear filters
              </Button>
            )}
          </FramePanel>
        )}
        {servers?.map((server) => (
          <ServerRow key={server.name} server={server} />
        ))}
        {hasNextPage && (
          <FramePanel className="flex justify-center py-2">
            <ProgressButton
              type="button"
              variant="outline"
              size="sm"
              busy={list.isFetchingNextPage}
              onClick={() => fetchNextPage()}
            >
              Show more
            </ProgressButton>
          </FramePanel>
        )}
      </Section>
    </>
  )
}

function SearchField({
  query,
  onSearch,
}: {
  query: string
  onSearch: (change: Partial<McpSearch>) => void
}) {
  const [text, setText] = useState(query)
  // The back button changes the address, and with it the field.
  const [last, setLast] = useState(query)
  const [asked, setAsked] = useState(query)
  if (last !== query) {
    setLast(query)
    // The answer to what was typed here leaves what was typed since alone.
    if (query !== asked) {
      setAsked(query)
      setText(query)
    }
  }
  useEffect(() => {
    const wanted = text.trim()
    if (wanted === query) return
    const timer = setTimeout(() => {
      setAsked(wanted)
      onSearch({ query: wanted })
    }, PAUSE)
    return () => clearTimeout(timer)
  }, [text, query, onSearch])
  return (
    <InputGroup className="min-w-48 flex-1 max-sm:basis-full">
      <InputGroupAddon>
        <SearchIcon />
      </InputGroupAddon>
      <InputGroupInput
        type="search"
        aria-label="Search MCP servers"
        placeholder="Search, for example github or postgres"
        autoComplete="off"
        maxLength={200}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
    </InputGroup>
  )
}

function ServerRow({ server }: { server: CatalogRow }) {
  const { name, title, description, publisher, repositoryUrl, version } = server
  return (
    <FramePanel className="flex min-h-15 items-center gap-3 py-2 transition-colors has-[a[data-row]:focus-visible]:bg-muted/50 has-[a[data-row]:hover]:bg-muted/50">
      <ServerPicture server={server} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Link
            data-row
            from="/bag/mcp"
            to="."
            search={(prev) => ({ ...prev, server: name })}
            resetScroll={false}
            preload={false}
            // The link covers its row, so all of it can be pressed.
            className="min-w-0 break-words font-medium text-sm outline-none after:absolute after:inset-0 focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"
          >
            {title}
          </Link>
          {server.isInBag && <Badge variant="success-light">In your bag</Badge>}
          {!server.canBeAdded && (
            <Badge variant="outline">Cannot be added from here</Badge>
          )}
        </div>
        <p className="line-clamp-2 break-words text-muted-foreground text-sm">
          {description}
        </p>
        <div className="text-muted-foreground text-xs">
          <Facts
            facts={[
              {
                key: "publisher",
                node: <span className="break-all">{publisher}</span>,
              },
              ...server.kinds.map((kind) => ({
                key: kind,
                node: RUN_KINDS[kind],
              })),
              {
                key: "version",
                node: <span className="break-all">Version {version}</span>,
              },
            ]}
          />
        </div>
      </div>
      {repositoryUrl && (
        // Above the link that covers the row.
        <ButtonAnchor
          variant="ghost"
          size="icon"
          className="relative shrink-0 text-muted-foreground max-md:min-w-11"
          href={repositoryUrl}
          target="_blank"
          rel="noopener noreferrer nofollow"
          aria-label={`Repository of ${title}`}
          title="Repository"
        >
          <FolderGit2Icon />
        </ButtonAnchor>
      )}
    </FramePanel>
  )
}

function RowsSkeleton() {
  return (
    <>
      <ItemRowSkeleton />
      <ItemRowSkeleton />
      <ItemRowSkeleton />
    </>
  )
}

export function CatalogSkeleton() {
  return (
    <div className="flex flex-col gap-6" role="status" aria-label="Loading">
      <Section title={<h2>Catalogue</h2>} description="From the MCP Registry.">
        <RowsSkeleton />
      </Section>
    </div>
  )
}
