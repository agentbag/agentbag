import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@workspace/ui/components/alert-dialog"
import { type ReactNode, useState } from "react"
import { ProgressButton } from "@/components/form"
import { WhileOpen } from "@/components/while-open"

/**
 * One plain question before something that cannot be undone. `onConfirm` answers
 * what went wrong, which stays in the window, or `null` to close it.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = "Keep it",
  onConfirm,
  onClose,
}: {
  open: boolean
  title: ReactNode
  description: ReactNode
  confirmLabel: string
  cancelLabel?: string
  onConfirm: () => Promise<ReactNode | null>
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<ReactNode | null>(null)

  const close = () => {
    setProblem(null)
    onClose()
  }
  const confirm = async () => {
    setBusy(true)
    setProblem(null)
    const found = await onConfirm()
    setBusy(false)
    if (found === null) close()
    else setProblem(found)
  }
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && !busy && close()}>
      <AlertDialogContent>
        <WhileOpen open={open}>
          <AlertDialogHeader>
            <AlertDialogTitle className="min-w-0 break-words">
              {title}
            </AlertDialogTitle>
            <AlertDialogDescription>{description}</AlertDialogDescription>
          </AlertDialogHeader>
          {problem && (
            <div role="alert" className="break-words text-destructive text-sm">
              {problem}
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{cancelLabel}</AlertDialogCancel>
            <ProgressButton
              type="button"
              variant="destructive"
              busy={busy}
              onClick={confirm}
            >
              {confirmLabel}
            </ProgressButton>
          </AlertDialogFooter>
        </WhileOpen>
      </AlertDialogContent>
    </AlertDialog>
  )
}
