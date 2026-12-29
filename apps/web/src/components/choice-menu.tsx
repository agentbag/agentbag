import { Button } from "@workspace/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu"
import { ChevronsUpDownIcon } from "lucide-react"

/** The menu's value for no choice. */
const ALL = ""

/** Narrows a list to one of its kinds. `null` is all of them. */
export function ChoiceMenu<T extends string>({
  name,
  all,
  options,
  value,
  onChange,
}: {
  /** What is chosen, such as "Source". */
  name: string
  /** The words for no choice, such as "All sources". */
  all: string
  options: { value: T; label: string }[]
  value: T | null
  onChange: (value: T | null) => void
}) {
  const chosen = options.find((each) => each.value === value)?.label
  const choose = (next: string) =>
    onChange(options.find((each) => each.value === next)?.value ?? null)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="outline"
            className="max-w-full max-md:min-h-11"
            aria-label={`${name}: ${chosen ?? "all"}. Choose a ${name.toLowerCase()}`}
          />
        }
      >
        <span className="truncate">{chosen ?? all}</span>
        <ChevronsUpDownIcon data-icon="inline-end" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="min-w-56 max-w-[calc(100vw-2rem)]"
      >
        <DropdownMenuRadioGroup value={value ?? ALL} onValueChange={choose}>
          <DropdownMenuRadioItem value={ALL} closeOnClick>
            {all}
          </DropdownMenuRadioItem>
          {options.map((each) => (
            <DropdownMenuRadioItem
              key={each.value}
              value={each.value}
              closeOnClick
            >
              {each.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
