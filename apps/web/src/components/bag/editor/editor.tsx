import {
  HookDefInput,
  McpServer,
  PluginInput,
  parseBagPath,
} from "@agentbag/contract"
import { useQuery } from "@tanstack/react-query"
import { type ShouldBlockFn, useBlocker } from "@tanstack/react-router"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet"
import { useCallback, useRef, useState } from "react"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { HOOK_SCRIPTS } from "@/lib/bag-items"
import { wholeFileQuery } from "@/lib/bag-queries"
import { serverFormOf } from "@/lib/server-form"
import type { ItemFile } from "@/server/services/bagContents"
import type { BagScreen } from "@/server/services/bagView"
import { CodeSkeleton, LoadProblem, useLastShown } from "../parts"
import { HookForm } from "./hook-form"
import { PluginForm } from "./plugin-form"
import { type EditorProps, type Opened, parseJson } from "./save"
import { ServerForm } from "./server-form"
import {
  FileForm,
  InstructionsForm,
  missingInstructions,
  SkillForm,
  TextForm,
} from "./text-forms"

export const ADDABLE = [
  "skill",
  "mcp",
  "hook",
  "script",
  "plugin",
  "instructions",
  "file",
] as const
export type Addable = (typeof ADDABLE)[number]

const TITLES: Record<Addable, { title: string; description: string }> = {
  skill: {
    title: "New skill",
    description: "Something your agents know how to do.",
  },
  mcp: { title: "New MCP server", description: "Tools your agents can use." },
  hook: { title: "New hook", description: "A command that runs by itself." },
  script: {
    title: "New hook script",
    description: "A file that your hooks can run.",
  },
  plugin: {
    title: "New plugin",
    description: "A program that your agents download.",
  },
  instructions: {
    title: "New instructions",
    description: "What your agents read before they start.",
  },
  file: { title: "New file", description: "One more file of this skill." },
}

/** The parts of the address that say what is open here. */
const EDITOR_PARAMS = ["add", "edit"] as const

const paramOf = (
  { search }: { search: object },
  name: (typeof EDITOR_PARAMS)[number]
) => (search as Record<string, unknown>)[name]

/** What the editor shows: something new, or a file of the bag. */
type Subject =
  | { add: Addable; folder: string | undefined }
  | { file: ItemFile; title: string }

/**
 * Adds a part of the bag or edits one. `add` and `edit` are from the page's
 * address, so both may name something that is not there.
 */
export function Editor({
  screen,
  add,
  edit,
  item,
  onClose,
}: {
  screen: BagScreen
  add: Addable | undefined
  /** The path of the file to edit. */
  edit: string | undefined
  /** The item that a new file belongs to. */
  item: string | undefined
  onClose: () => void
}) {
  const subject = subjectOf(screen, add, edit, item)
  // What is edited stays the same while the bag changes under it, and stays open
  // when it leaves the bag: what was typed is not lost by that.
  const key = add ?? edit
  const [opened, setOpened] = useState({ key, subject })
  if (opened.key !== key || (!opened.subject && subject)) {
    setOpened({ key, subject })
  }
  const shown = useLastShown(opened.subject)

  // Every way out changes the address, the back button too, so it is asked there.
  const isDirty = useRef(false)
  const setDirty = useCallback((next: boolean) => {
    isDirty.current = next
  }, [])
  const shouldBlockFn = useCallback<ShouldBlockFn>(
    ({ current, next }) =>
      isDirty.current &&
      (current.pathname !== next.pathname ||
        EDITOR_PARAMS.some(
          (each) => paramOf(current, each) !== paramOf(next, each)
        )),
    []
  )
  const leaving = useBlocker({
    shouldBlockFn,
    enableBeforeUnload: () => isDirty.current,
    withResolver: true,
  })
  const done = useCallback(() => {
    isDirty.current = false
    onClose()
  }, [onClose])
  return (
    <Sheet
      open={opened.subject !== undefined}
      onOpenChange={(open) => open || onClose()}
      // A click beside it must not cost what was typed.
      disablePointerDismissal
    >
      <SheetContent className="data-[side=right]:w-full data-[side=right]:sm:max-w-2xl">
        {shown && (
          <>
            <SheetHeader className="pr-14">
              <SheetTitle className="min-w-0 break-words">
                {"add" in shown
                  ? TITLES[shown.add].title
                  : `Edit ${shown.title}`}
              </SheetTitle>
              <SheetDescription className="break-all">
                {"add" in shown
                  ? TITLES[shown.add].description
                  : shown.file.path}
              </SheetDescription>
            </SheetHeader>
            <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable] px-4 pt-1 pb-6">
              <Form
                subject={shown}
                screen={screen}
                onDone={done}
                onDirty={setDirty}
              />
            </div>
          </>
        )}
        <ConfirmDialog
          open={leaving.status === "blocked"}
          title="Close without saving?"
          description="What you typed here is lost."
          confirmLabel="Close"
          cancelLabel="Keep editing"
          onConfirm={async () => {
            isDirty.current = false
            leaving.proceed?.()
            return null
          }}
          onClose={() => leaving.reset?.()}
        />
      </SheetContent>
    </Sheet>
  )
}

function subjectOf(
  screen: BagScreen,
  add: Addable | undefined,
  edit: string | undefined,
  item: string | undefined
): Subject | undefined {
  if (screen.bag.readOnly) return
  if (add === "instructions" && missingInstructions(screen).length === 0) return
  if (add === "file" && !item?.startsWith("skills/")) return
  if (add) return { add, folder: add === "script" ? HOOK_SCRIPTS : item }
  if (edit === undefined) return
  for (const { items } of screen.groups) {
    for (const { files, title } of items) {
      const file = files.find(({ path }) => path === edit)
      if (file && file.state !== "removed") return { file, title }
    }
  }
}

function Form({ subject, ...props }: EditorProps & { subject: Subject }) {
  if ("file" in subject) return <EditFile file={subject.file} {...props} />
  switch (subject.add) {
    case "skill":
      return <SkillForm {...props} />
    case "mcp":
      return <ServerForm {...props} />
    case "hook":
      return <HookForm {...props} />
    case "plugin":
      return <PluginForm {...props} />
    case "instructions":
      return <InstructionsForm {...props} />
    case "script":
    case "file":
      return <FileForm folder={subject.folder ?? ""} {...props} />
  }
}

function EditFile({ file, ...props }: EditorProps & { file: ItemFile }) {
  const { path, sha256 } = file
  const { data, error, refetch } = useQuery(
    wholeFileQuery(props.screen.bag.id, path, sha256)
  )
  if (error && !data) {
    return <LoadProblem error={error} what="This file" onRetry={refetch} />
  }
  if (!data) return <CodeSkeleton />
  if (data.status !== "text") {
    return (
      <p className="text-muted-foreground text-sm">
        {data.status === "binary"
          ? "Only text can be edited here."
          : "This file is no longer in the bag."}
      </p>
    )
  }
  // The file may be a newer one than the page knew when it asked.
  const opened = { path, base: data.sha256, text: data.text }
  return <FormFor opened={opened} {...props} />
}

/** Servers, hooks and plugins have a form, unless it could not show all of one. */
function FormFor({ opened, ...props }: EditorProps & { opened: Opened }) {
  const { path, base, text } = opened
  const kind = parseBagPath(path)?.kind
  if (kind === "mcp") {
    const server = McpServer.safeParse(parseJson(text)).data
    const form = server && serverFormOf(server)
    if (form) {
      return <ServerForm opened={{ path, base, server, form }} {...props} />
    }
  }
  if (kind === "hook") {
    const hook = HookDefInput.safeParse(parseJson(text)).data
    if (hook) return <HookForm opened={{ path, base, hook }} {...props} />
  }
  if (kind === "plugin") {
    const plugin = PluginInput.safeParse(parseJson(text)).data
    if (plugin) return <PluginForm opened={{ path, base, plugin }} {...props} />
  }
  return <TextForm opened={opened} {...props} />
}
