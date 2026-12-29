import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldTitle,
} from "@workspace/ui/components/field"
import { Switch } from "@workspace/ui/components/switch"
import { type ReactNode, useId } from "react"

/** How the switches of one machine stand next to each other. */
export const SWITCH_GRID = "grid gap-2 sm:grid-cols-2 xl:grid-cols-3"

/** One thing that is on or off, with a line about it. All of it is the switch. */
export function SwitchCard({
  title,
  label,
  checked,
  disabled,
  onChange,
  children,
}: {
  title: string
  /** The name of the switch, where the title alone does not say of what. */
  label: string
  checked: boolean
  disabled: boolean
  onChange: (on: boolean) => void
  children: ReactNode
}) {
  const id = useId()
  return (
    <FieldLabel
      htmlFor={id}
      className="cursor-pointer has-data-checked:border-border has-data-disabled:cursor-default has-data-checked:bg-transparent dark:has-data-checked:border-border dark:has-data-checked:bg-transparent"
    >
      <Field orientation="horizontal" className="max-md:min-h-11">
        <FieldContent className="min-w-0">
          <FieldTitle>{title}</FieldTitle>
          <FieldDescription id={`${id}-state`} className="text-xs">
            {children}
          </FieldDescription>
        </FieldContent>
        <Switch
          id={id}
          aria-label={label}
          aria-describedby={`${id}-state`}
          checked={checked}
          disabled={disabled}
          onCheckedChange={onChange}
        />
      </Field>
    </FieldLabel>
  )
}
