import type { ReactNode } from "react"
import { useLastShown } from "@/components/bag/parts"

/**
 * Around everything that a dialog shows. While the dialog fades out it still
 * shows what it held, so it does not empty and shrink on its way.
 */
export function WhileOpen({
  open,
  children,
}: {
  open: boolean
  children: ReactNode
}) {
  return useLastShown(open ? children : undefined)
}
