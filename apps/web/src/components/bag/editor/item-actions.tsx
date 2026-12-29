import { parseBagPath } from "@agentbag/contract"
import { FilePlusIcon, PencilIcon, Trash2Icon } from "lucide-react"
import { ButtonLink } from "@/components/button-link"
import { ProgressButton } from "@/components/form"
import { HOOK_SCRIPTS } from "@/lib/bag-items"
import type { Item, ItemFile } from "@/server/services/bagContents"
import type { BagScreen } from "@/server/services/bagView"
import { useBagChange } from "../use-bag-change"

/** Adds a file to an item, and takes the whole item out of the bag. */
export function ItemActions({
  item,
  screen: { bag, head },
}: {
  item: Item
  screen: BagScreen
}) {
  const { change, busy, blocked } = useBagChange(bag.id, head?.seq ?? 0)
  if (bag.readOnly || item.change === "removed") return null
  const add = item.id.startsWith("skills/")
    ? ("file" as const)
    : item.id === HOOK_SCRIPTS
      ? ("script" as const)
      : null
  return (
    <div className="flex flex-wrap items-center gap-2 pt-3">
      {add && (
        <ButtonLink
          variant="outline"
          size="sm"
          from="/bag"
          to="."
          search={(prev) => ({ ...prev, add })}
          resetScroll={false}
          preload={false}
        >
          <FilePlusIcon data-icon="inline-start" />
          Add file
        </ButtonLink>
      )}
      <ProgressButton
        type="button"
        variant="outline"
        size="sm"
        busy={busy}
        disabled={blocked}
        onClick={() => change({ do: "remove-item", id: item.id })}
      >
        <Trash2Icon data-icon="inline-start" />
        Remove from the bag
      </ProgressButton>
    </div>
  )
}

/** Edits one file, and takes it out when its item has more of them. */
export function FileActions({
  file: { path, state },
  isOnly,
  screen: { bag, head },
}: {
  file: ItemFile
  isOnly: boolean
  screen: BagScreen
}) {
  const { change, busy, blocked } = useBagChange(bag.id, head?.seq ?? 0)
  if (bag.readOnly || state === "removed") return null
  const parsed = parseBagPath(path)
  const canRemove = !isOnly && parsed?.rest !== "SKILL.md"
  return (
    <>
      {canRemove && (
        <ProgressButton
          type="button"
          variant="outline"
          size="sm"
          busy={busy}
          disabled={blocked}
          onClick={() => change({ do: "remove-file", path })}
        >
          Remove file
        </ProgressButton>
      )}
      {parsed && (
        <ButtonLink
          variant="outline"
          size="sm"
          from="/bag"
          to="."
          search={(prev) => ({ ...prev, edit: path })}
          resetScroll={false}
          preload={false}
        >
          <PencilIcon data-icon="inline-start" />
          Edit
        </ButtonLink>
      )}
    </>
  )
}
