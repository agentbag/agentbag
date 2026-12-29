import { type ReactNode, useState } from "react"
import { FileTree } from "@/components/bag/file-tree"
import { CodeSkeleton, LoadProblem } from "@/components/bag/parts"
import { extensionOf, sizeText, typeText } from "@/components/bag/text"
import { CodeBlock } from "@/components/reui/code-block/code-block"
import { Frame, FrameHeader, FramePanel } from "@/components/reui/frame"
import type { ItemFile } from "@/server/services/bagContents"
import type { FileView } from "@/server/services/bagView"

/** Colouring a longer text makes the page wait. */
const MOST_COLOURED = 60_000

/** The files of a skill, one of them open. `children` shows that one. */
export function SkillFiles<File extends ItemFile>({
  files,
  children,
  onAim,
}: {
  files: File[]
  children: (file: File) => ReactNode
  /** A person is about to press this file: the moment to start reading it. */
  onAim?: (file: File) => void
}) {
  const [name, setName] = useState("SKILL.md")
  const file = files.find((each) => each.name === name) ?? files[0]
  if (!file) return null
  return (
    <div className="flex flex-col gap-4 md:flex-row">
      {files.length > 1 && (
        <div className="shrink-0 max-md:max-h-56 max-md:overflow-y-auto md:w-48">
          <FileTree
            key={files.map((each) => each.name).join("\n")}
            files={files}
            selected={file.name}
            onSelect={setName}
            onAim={(aimed) => {
              const about = files.find((each) => each.name === aimed)
              if (about) onAim?.(about)
            }}
          />
        </div>
      )}
      <div className="min-w-0 flex-1">
        <Frame stacked spacing="sm">
          <FrameHeader>
            <h3 className="break-all font-mono text-sm">{file.name}</h3>
          </FrameHeader>
          {children(file)}
        </Frame>
      </div>
    </div>
  )
}

/** What one file holds, or why it is not shown. */
export function FileContents({
  name,
  view,
  error = null,
  onRetry,
}: {
  name: string
  view: FileView | undefined
  error?: Error | null
  onRetry?: () => void
}) {
  if (!view) {
    return (
      <FramePanel className="p-0">
        {error && onRetry ? (
          <div className="p-3">
            <LoadProblem error={error} what="This file" onRetry={onRetry} />
          </div>
        ) : (
          <CodeSkeleton />
        )}
      </FramePanel>
    )
  }
  if (view.status !== "text" || view.text === "") {
    return (
      <FramePanel className="text-muted-foreground">
        {view.status === "text"
          ? "This file is empty."
          : view.status === "binary"
            ? `${typeText(name)}, ${sizeText(view.size)}. Only text is shown here.`
            : "This file is not there any more."}
      </FramePanel>
    )
  }
  return (
    <>
      <FramePanel className="p-0">
        <CodeBlock
          code={view.text}
          language={extensionOf(name)}
          highlight={view.text.length <= MOST_COLOURED}
          showLineNumbers
          defaultWrap
          variant="ghost"
          label={`Contents of ${name}`}
        />
      </FramePanel>
      {view.cut && (
        <FramePanel className="text-muted-foreground">
          Only the start of this file is shown.
        </FramePanel>
      )}
    </>
  )
}
