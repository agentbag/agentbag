import { useQuery } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@workspace/ui/components/tabs"
import { LockIcon } from "lucide-react"
import { useCallback, useEffect, useRef } from "react"
import { BagHeader, BagHeaderSkeleton } from "@/components/bag/bag-header"
import { Contents, ContentsSkeleton } from "@/components/bag/contents"
import { ADDABLE, type Addable, Editor } from "@/components/bag/editor/editor"
import { EmptyBag } from "@/components/bag/empty-bag"
import { GROUPS } from "@/components/bag/groups"
import { History } from "@/components/bag/history"
import { ItemSheet } from "@/components/bag/item-sheet"
import { LoadProblem } from "@/components/bag/parts"
import { useLiveBags } from "@/components/bag/use-live-bags"
import { VersionSheet } from "@/components/bag/version-sheet"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { PageHeader } from "@/components/shell/app-shell"
import { bagScreenQuery } from "@/lib/bag-queries"
import { pageHead } from "@/lib/page-title"
import { readAhead } from "@/lib/queries"
import type { Group } from "@/server/services/bagContents"
import type { BagScreen } from "@/server/services/bagView"

/** The page's address says what is open, so the back button closes it. */
type Search = {
  bag?: string
  view?: "history"
  /** The part of the bag that is shown. Without it, the start of each. */
  section?: Group["kind"] | undefined
  item?: string
  version?: number
  /** What is being added, and the path of the file that is being edited. */
  add?: Addable
  edit?: string
}

const isAddable = (value: unknown): value is Addable =>
  ADDABLE.some((each) => each === value)

export const Route = createFileRoute("/_app/bag")({
  validateSearch: ({
    bag,
    view,
    section,
    item,
    version,
    add,
    edit,
  }): Search => ({
    ...(typeof bag === "string" && { bag }),
    ...(view === "history" && { view }),
    // Always named: what is left out here, the router passes on as it came.
    section:
      typeof section === "string" && Object.hasOwn(GROUPS, section)
        ? (section as Group["kind"])
        : undefined,
    ...(typeof item === "string" && { item }),
    ...(Number.isInteger(version) &&
      Number(version) > 0 && { version: Number(version) }),
    ...(isAddable(add) && { add }),
    ...(typeof edit === "string" && { edit }),
  }),
  loaderDeps: ({ search: { bag } }) => ({ bag }),
  loader: ({ context, deps }) =>
    readAhead(context.queryClient, bagScreenQuery(deps.bag)),
  head: pageHead("Bag"),
  component: Bag,
})

function Bag() {
  const { bag: slug } = Route.useSearch()
  useLiveBags()
  const { data: screen, error, refetch } = useQuery(bagScreenQuery(slug))

  if (screen === undefined) {
    return error ? (
      <>
        <PageTitle />
        <LoadProblem error={error} what="Your bag" onRetry={refetch} />
      </>
    ) : (
      <>
        <BagHeaderSkeleton />
        <ContentsSkeleton />
      </>
    )
  }
  return (
    <>
      {screen?.head ? (
        <FilledBag screen={screen} />
      ) : (
        <NoItems screen={screen} />
      )}
      {/* Here for both, so that a first sync does not empty its form. */}
      {screen && <BagEditor screen={screen} />}
    </>
  )
}

function NoItems({ screen }: { screen: BagScreen | null }) {
  const isSecond = screen && screen.bag.id !== screen.bags[0]?.id
  return (
    <>
      {screen ? <BagHeader screen={screen} /> : <PageTitle />}
      <EmptyBag slug={isSecond ? screen.bag.slug : undefined} />
    </>
  )
}

function PageTitle() {
  return (
    <PageHeader
      title="Bag"
      description="Your coding agents' setup, the same on every machine."
    />
  )
}

/** Beside the page, for as long as its address says so. */
function BagEditor({ screen }: { screen: BagScreen }) {
  const { add, edit, item } = Route.useSearch()
  const navigate = Route.useNavigate()
  const close = useCallback(
    () =>
      navigate({
        search: (prev) => ({ ...prev, add: undefined, edit: undefined }),
        replace: true,
        resetScroll: false,
      }),
    [navigate]
  )
  return (
    <Editor screen={screen} add={add} edit={edit} item={item} onClose={close} />
  )
}

function FilledBag({ screen }: { screen: BagScreen }) {
  const search = Route.useSearch()
  const { view = "contents", section, item, version, add, edit } = search
  const isEditing = add !== undefined || edit !== undefined
  const navigate = Route.useNavigate()
  const go = (change: Partial<Search>, replace: boolean) =>
    navigate({
      search: (prev) => ({ ...prev, ...change }),
      replace,
      resetScroll: false,
    })
  const items = screen.groups.flatMap((group) => group.items)
  const shown = items.find((each) => each.id === item)

  // An item that leaves the bag leaves the address too, or it would open by
  // itself when the removal is undone.
  const seen = useRef<string>(undefined)
  const gone = shown === undefined && item !== undefined
  useEffect(() => {
    if (!gone) seen.current = item
    else if (seen.current === item) {
      navigate({
        search: (prev) => ({ ...prev, item: undefined }),
        replace: true,
        resetScroll: false,
      })
    }
  }, [gone, item, navigate])
  return (
    <>
      <BagHeader screen={screen} />
      {screen.bag.readOnly && (
        <Alert variant="warning" role="note">
          <LockIcon />
          <AlertTitle>This bag is read-only</AlertTitle>
          <AlertDescription>
            Your plan has no room for it. You can look at everything here, and
            nothing in it is lost.
          </AlertDescription>
        </Alert>
      )}
      <Tabs
        value={view}
        onValueChange={(value) =>
          go({ view: value === "history" ? value : undefined }, false)
        }
        className="gap-6"
      >
        <TabsList>
          <TabsTrigger value="contents" className="px-3">
            Contents
          </TabsTrigger>
          <TabsTrigger value="history" className="px-3">
            History
          </TabsTrigger>
        </TabsList>
        {/* The panel that leaves would stand above the new one for a moment. */}
        <TabsContent
          value="contents"
          className="flex flex-col gap-6 data-ending-style:hidden"
        >
          <Contents screen={screen} section={section} />
        </TabsContent>
        <TabsContent value="history" className="data-ending-style:hidden">
          <History screen={screen} />
        </TabsContent>
      </Tabs>
      <ItemSheet
        screen={screen}
        // The editor takes its place, and gives it back.
        item={isEditing ? undefined : shown}
        onClose={() => go({ item: undefined }, true)}
      />
      <VersionSheet
        screen={screen}
        seq={version}
        onClose={() => go({ version: undefined }, true)}
      />
    </>
  )
}
