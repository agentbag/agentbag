import { useQuery } from "@tanstack/react-query"
import { useMemo } from "react"
import { CodeBlock } from "@/components/reui/code-block/code-block"
import { bagFileChangeQuery } from "@/lib/bag-queries"
import type { FileChange } from "@/server/services/bagView"
import { CodeSkeleton, LoadProblem } from "./parts"
import { readPatch } from "./patch"
import { sizeText, typeText } from "./text"

/** The lines that a version changed in one file. */
export function FileChangeView(change: {
  bagId: string
  seq: number
  path: string
  compare: "parent" | "replaced"
}) {
  const { data, error, refetch } = useQuery(bagFileChangeQuery(change))
  if (data) return <Change change={data} path={change.path} />
  if (!error) return <CodeSkeleton />
  return (
    <div className="p-3">
      <LoadProblem error={error} what="This change" onRetry={refetch} />
    </div>
  )
}

/** One change that is there already. */
export function Change({ change, path }: { change: FileChange; path: string }) {
  const patch = change.status === "text" ? change.patch : ""
  const parsed = useMemo(() => readPatch(patch), [patch])
  if (change.status === "gone") {
    return <Note>What this file held is no longer stored.</Note>
  }
  if (change.status === "binary") {
    const { before, after } = change
    const sizes = [before, after]
      .map((size) => (size === null ? "nothing" : sizeText(size)))
      .join(" to ")
    return (
      <Note>
        {typeText(path)}, from {sizes}. Only text is shown here.
      </Note>
    )
  }
  if (!parsed) return <Note>No line of text differs.</Note>
  if (parsed.raw !== null) {
    return (
      <>
        <Note>
          This change cannot be laid out line by line, so it is shown as plain
          text.
        </Note>
        <CodeBlock
          code={parsed.raw}
          highlight={false}
          defaultWrap
          variant="ghost"
          label={`Changes in ${path}`}
        />
        {change.cut && <Note>Only the start of this change is shown.</Note>}
      </>
    )
  }
  return (
    <>
      <p className="px-4 pt-3 text-muted-foreground text-xs tabular-nums">
        {parsed.added} added, {parsed.removed} removed
      </p>
      <CodeBlock
        lines={parsed.lines}
        showLineNumbers
        defaultWrap
        variant="ghost"
        label={`Changes in ${path}`}
      />
      {change.cut && <Note>Only the start of this change is shown.</Note>}
    </>
  )
}

function Note({ children }: { children: React.ReactNode }) {
  return <p className="p-4 text-muted-foreground text-sm">{children}</p>
}
