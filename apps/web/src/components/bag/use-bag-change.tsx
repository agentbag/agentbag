import {
  useIsMutating,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query"
import { isRedirect } from "@tanstack/react-router"
import { useState } from "react"
import { toast } from "sonner"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { BAG_KEY } from "@/lib/bag-queries"
import { useSignInAgain } from "@/lib/sign-in-again"
import { NO_ANSWER } from "@/lib/use-action"
import { type BagChange, changeBag } from "@/server/functions/bag"
import { useLastShown } from "./parts"
import { listNames, refusalText } from "./text"

const MUTATION_KEY = ["bag-change"]

const partOfPro = (packs: string[]) =>
  `${packs.length === 1 ? "is" : "are"} part of Pro`

/** What the toast says: what the bag holds now. `leftOut` names packs. */
function titleOf(change: BagChange, leftOut: string[]) {
  const without =
    leftOut.length > 0
      ? ` without ${listNames(leftOut)}, which ${partOfPro(leftOut)}`
      : ""
  switch (change.do) {
    case "undo":
      return `Last change undone${without}`
    case "restore":
      return without
        ? `Restored version ${change.seq}${without}`
        : `Version ${change.seq} restored`
    case "restore-file":
      return "File restored"
    case "use-pack-version":
      return "Pack's version is back"
    case "add-pack":
      return "Pack added"
    case "remove-pack":
      return "Pack removed"
    case "write":
      return change.base === null ? "Added to the bag" : "Change saved"
    case "switch-plugin":
      return change.on ? "Plugin switched on" : "Plugin switched off"
    case "remove-file":
      return "File removed"
    case "remove-item":
      return change.id.startsWith("skills/")
        ? "Skill removed"
        : "Removed from the bag"
    case "add-server":
      return "MCP server added"
    case "update-server":
      return "MCP server updated"
    case "add-skill":
    case "add-skill-from-address":
      return "Skill added"
    case "update-skill":
      return "Skill updated"
  }
}

type Input = {
  change: BagChange
  seenSeq: number
  /** What the toast says, when the change alone does not tell. */
  title?: string
  /** `false` when the plan does not let the change be taken back. */
  undo?: boolean
  /** What takes the change back in a bag that never held anything. */
  inverse?: BagChange
  /** Runs when the bag holds the change. */
  onDone?: () => void
  /** The person agreed to lose the packs that this takes out for good. */
  confirmed?: boolean
  /** Asked for in a toast, whose button may be gone from the page by now. */
  fromToast?: boolean
  /** Asked for in a form, which shows a refusal itself. */
  inForm?: boolean
}

/** What takes a change back. An empty bag has no version to restore. */
function inverseOf(
  change: BagChange,
  before: number,
  first: BagChange | null = null
): BagChange | null {
  if (before > 0) return { do: "restore", seq: before }
  if (change.do === "write") {
    // Of a skill and of the scripts, the item is the folder.
    const id = change.path.replace(/^(skills\/[^/]+|hooks\/scripts)\/.*$/, "$1")
    return { do: "remove-item", id }
  }
  if (change.do === "add-server") {
    return { do: "remove-item", id: `mcp/${change.name}.json` }
  }
  if (change.do !== "add-pack") return first
  return { do: "remove-pack", slug: change.slug }
}

/**
 * Changes a bag and says so, with a way back. `busy` belongs to this button,
 * `blocked` is true while any change of the page is on its way. Show `question`
 * next to a button that undoes or restores: it asks before a Pro pack is lost.
 */
export function useBagChange(bagId: string, seenSeq: number) {
  const queryClient = useQueryClient()
  const signInAgain = useSignInAgain()
  const blocked = useIsMutating({ mutationKey: MUTATION_KEY }) > 0
  const [asking, setAsking] = useState<Question | null>(null)

  const { mutate, mutateAsync, isPending } = useMutation({
    mutationKey: MUTATION_KEY,
    mutationFn: ({ change, seenSeq, confirmed = false }: Input) =>
      changeBag({ data: { bagId, change, seenSeq, confirmed } }),
    onSuccess: (outcome, input) => {
      const { change, title, undo = true, confirmed, fromToast } = input
      const { inverse: first } = input
      if (outcome.status === "confirm") {
        const { packs } = outcome
        if (!fromToast) return setAsking({ input, packs })
        toast.error("Nothing was changed", {
          description: `It would take out ${listNames(packs)}, which ${partOfPro(packs)} and could not come back.`,
        })
        return
      }
      if (outcome.status === "refused") {
        if (input.inForm) return
        toast.error("Nothing was changed", {
          description: refusalText(outcome.reason, change.do, outcome.message),
        })
        return
      }
      if (!outcome.created) {
        toast.info("Nothing to change", {
          description: "The bag holds this already.",
        })
        return
      }
      const { seq, before, leftOut } = outcome
      input.onDone?.()
      // It would not bring back a pack that only Pro may add.
      const hasWayBack = undo && !confirmed && leftOut.length === 0
      const inverse = hasWayBack ? inverseOf(change, before, first) : null
      toast.success(title ?? titleOf(change, leftOut), {
        description: `This is version ${seq}. Your machines get it on their next sync.`,
        action: inverse && {
          label: "Undo",
          onClick: () =>
            mutate({ change: inverse, seenSeq: seq, fromToast: true }),
        },
      })
    },
    onError: (error, { inForm }) => {
      if (isRedirect(error)) return signInAgain()
      if (inForm) return
      toast.error("Nothing was changed", {
        description: "The server did not answer as it should. Try again.",
      })
    },
    // Also after a refusal: the bag may not be what the page shows.
    onSettled: () => queryClient.invalidateQueries({ queryKey: BAG_KEY }),
  })

  return {
    change: (
      change: BagChange,
      say?: Pick<Input, "title" | "undo" | "inverse" | "onDone">
    ) => mutate({ change, seenSeq, ...say }),
    /** For a form: answers why nothing was changed, or `null` when it was. */
    attempt: async (change: BagChange) => {
      try {
        const outcome = await mutateAsync({ change, seenSeq, inForm: true })
        return outcome.status === "refused"
          ? refusalText(outcome.reason, change.do, outcome.message)
          : null
      } catch {
        return NO_ANSWER
      }
    },
    busy: isPending,
    blocked,
    question: (
      <LosesPacks
        question={asking}
        onConfirm={({ input }) => mutate({ ...input, confirmed: true })}
        onClose={() => setAsking(null)}
      />
    ),
  }
}

/** A change that waits for a yes, and the packs that it takes out for good. */
type Question = { input: Input; packs: string[] }

function LosesPacks({
  question,
  onConfirm,
  onClose,
}: {
  question: Question | null
  onConfirm: (question: Question) => void
  onClose: () => void
}) {
  const shown = useLastShown(question ?? undefined)
  if (!shown) return null
  const { input, packs } = shown
  const names = listNames(packs)
  const isUndo = input.change.do === "undo"
  return (
    <ConfirmDialog
      open={question !== null}
      title={isUndo ? `Undo and lose ${names}?` : `Restore and lose ${names}?`}
      description={`This takes ${names} out of the bag. ${packs.length === 1 ? "It is part of Pro and comes" : "They are part of Pro and come"} back only on Pro.`}
      confirmLabel={isUndo ? "Undo" : "Restore"}
      onConfirm={async () => {
        onConfirm(shown)
        return null
      }}
      onClose={onClose}
    />
  )
}
