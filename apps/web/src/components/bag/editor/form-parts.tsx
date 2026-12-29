import { Button } from "@workspace/ui/components/button"
import { type ReactNode, useEffect } from "react"

/** Tells the editor that closing it would lose something. */
export function Unsaved({
  isDirty,
  onDirty,
}: {
  isDirty: boolean
  onDirty: (isDirty: boolean) => void
}) {
  useEffect(() => onDirty(isDirty), [isDirty, onDirty])
  return null
}

/** The buttons that end a form. */
export function FormEnd({
  onCancel,
  children,
}: {
  onCancel: () => void
  children: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {children}
      <Button type="button" variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  )
}
