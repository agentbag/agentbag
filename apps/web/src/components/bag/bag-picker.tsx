import { Button } from "@workspace/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu"
import { ChevronsUpDownIcon } from "lucide-react"
import type { BagScreen } from "@/server/services/bagView"
import { BagChoices } from "./bag-menu"

/** Says which bag a screen is about, and switches it. */
export function BagPicker({
  bag,
  bags,
  onChoose,
}: {
  bag: { name: string; slug: string }
  bags: BagScreen["bags"]
  onChoose: (slug: string) => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="outline"
            className="max-w-full max-md:min-h-11"
            aria-label={`Bag: ${bag.name}. Switch bag`}
          />
        }
      >
        <span className="truncate">{bag.name}</span>
        <ChevronsUpDownIcon data-icon="inline-end" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="min-w-48 max-w-[min(20rem,calc(100vw-2rem))]"
      >
        <BagChoices bags={bags} current={bag.slug} onChoose={onChoose} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
