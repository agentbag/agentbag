import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet"
import { type CSSProperties, useRef, useState } from "react"
import { ProgressButton } from "@/components/form"
import { Badge } from "@/components/reui/badge"
import { CodeBlock } from "@/components/reui/code-block/code-block"
import { Frame, FrameHeader, FramePanel } from "@/components/reui/frame"
import { SkillSource, skillOrigin } from "@/components/skills/skill-source"
import { bagFileQuery } from "@/lib/bag-queries"
import type { Item, ItemFile } from "@/server/services/bagContents"
import type { BagScreen } from "@/server/services/bagView"
import { ItemFacts, originOf } from "./contents"
import { FileActions, ItemActions } from "./editor/item-actions"
import { FileTree } from "./file-tree"
import { CodeSkeleton, LoadProblem, useLastShown } from "./parts"
import { PluginPanel } from "./plugin-panel"
import { firstFile, readFileAhead } from "./read-ahead"
import { extensionOf, sizeText, typeText } from "./text"
import { useBagChange } from "./use-bag-change"

/** Colouring a longer text makes the page wait. */
const MOST_COLOURED = 60_000
/** More than a screen holds. Laying out a long file would hold up the sheet. */
const FIRST_LINES = 60

export function ItemSheet({
  screen,
  item,
  onClose,
}: {
  screen: BagScreen
  item: Item | undefined
  onClose: () => void
}) {
  const shown = useLastShown(item)
  const [settled, setSettled] = useState(false)
  const popup = useRef<HTMLDivElement>(null)
  return (
    <Sheet
      open={item !== undefined}
      onOpenChange={(open) => open || onClose()}
      onOpenChangeComplete={setSettled}
    >
      <SheetContent
        ref={popup}
        // The first button in it takes the item out of the bag.
        initialFocus={popup}
        className="outline-none data-[side=right]:w-full data-[side=right]:sm:max-w-3xl"
      >
        {shown && (
          <ItemView
            key={shown.id}
            item={shown}
            screen={screen}
            settled={settled}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}

function ItemView({
  item,
  screen,
  settled,
}: {
  item: Item
  screen: BagScreen
  /** The sheet has finished sliding in. */
  settled: boolean
}) {
  const { files } = item
  const queryClient = useQueryClient()
  const [name, setName] = useState(() => firstFile(item)?.name)
  // A sync may have taken the file away.
  const file = files.find((each) => each.name === name) ?? files[0]
  const { change } = originOf(item)
  return (
    <>
      <SheetHeader className="pr-14">
        <div className="flex flex-wrap items-center gap-2">
          <SheetTitle className="min-w-0 break-words">{item.title}</SheetTitle>
          {change && <Badge variant="outline">{change}</Badge>}
        </div>
        {item.description && (
          <SheetDescription>{item.description}</SheetDescription>
        )}
        {item.code && (
          <code className="break-all font-mono text-muted-foreground text-xs">
            {item.code}
          </code>
        )}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-1 text-muted-foreground text-xs">
          <ItemFacts item={item} />
        </div>
        <SkillSource origin={skillOrigin(screen.origins, item.id)} />
        <ItemActions item={item} screen={screen} />
      </SheetHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto [scrollbar-gutter:stable] px-4 pt-1 pb-4 md:flex-row">
        {files.length > 1 && file && (
          <div className="shrink-0 md:w-48">
            <FileTree
              key={files.map((each) => each.name).join("\n")}
              files={files}
              selected={file.name}
              onSelect={setName}
              onAim={(aimed) =>
                readFileAhead(
                  queryClient,
                  screen.bag.id,
                  files.find((each) => each.name === aimed)
                )
              }
            />
            {item.fileCount > files.length && (
              <p className="px-3 py-2 text-muted-foreground text-xs">
                and {item.fileCount - files.length} more
              </p>
            )}
          </div>
        )}
        {file && (
          <div className="flex min-w-0 flex-1 flex-col gap-4">
            {item.plugin && <PluginPanel item={item} screen={screen} />}
            <FileView
              key={file.path}
              file={file}
              isOnly={item.fileCount === 1}
              screen={screen}
              settled={settled}
            />
          </div>
        )}
      </div>
    </>
  )
}

const firstLines = (text: string) => text.split("\n", FIRST_LINES).join("\n")

/** Room for the last line's number, also while only the first lines are shown. */
const NUMBERS_WIDTH =
  "[&_pre]:[--code-block-gutter-width:calc(var(--digits)*1ch+var(--code-block-gutter-gap)+var(--code-block-padding))]!"

const digitsOf = (text: string) =>
  ({
    "--digits": Math.max(2, String(text.split("\n").length).length),
  }) as CSSProperties

const STATES = {
  own: null,
  pack: null,
  changed: "Changed by you",
  removed: "Removed by you",
}

function FileView({
  file,
  isOnly,
  screen,
  settled,
}: {
  file: ItemFile
  isOnly: boolean
  screen: BagScreen
  settled: boolean
}) {
  const { bag, head } = screen
  const { path, name, sha256, state } = file
  const { data, error, refetch } = useQuery({
    ...bagFileQuery(bag.id, path, sha256),
    // A sync that changes this file while it is read does not empty the page.
    placeholderData: keepPreviousData,
  })
  const { change, busy, blocked } = useBagChange(bag.id, head?.seq ?? 0)
  const label = STATES[state]
  return (
    <Frame stacked spacing="sm">
      <FrameHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 className="min-w-0 break-all font-mono text-sm">{name}</h3>
          {label && <Badge variant="outline">{label}</Badge>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {label && (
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
          )}
          <FileActions file={file} isOnly={isOnly} screen={screen} />
        </div>
      </FrameHeader>
      <FramePanel className="p-0">
        {error && !data ? (
          <div className="p-3">
            <LoadProblem error={error} what="This file" onRetry={refetch} />
          </div>
        ) : !data ? (
          <CodeSkeleton />
        ) : data.status === "text" && data.text !== "" ? (
          <CodeBlock
            code={settled ? data.text : firstLines(data.text)}
            language={extensionOf(path)}
            highlight={data.text.length <= MOST_COLOURED}
            showLineNumbers
            className={NUMBERS_WIDTH}
            style={digitsOf(data.text)}
            defaultWrap
            variant="ghost"
            label={`Contents of ${name}`}
          />
        ) : (
          <p className="p-4 text-muted-foreground text-sm">
            {data.status === "text"
              ? "This file is empty."
              : data.status === "binary"
                ? `${typeText(path)}, ${sizeText(data.size)}. Only text is shown here.`
                : "This file is no longer in the bag."}
          </p>
        )}
      </FramePanel>
      {data?.status === "text" && data.cut && (
        <FramePanel className="text-muted-foreground">
          Only the start of this file is shown.
        </FramePanel>
      )}
    </Frame>
  )
}
