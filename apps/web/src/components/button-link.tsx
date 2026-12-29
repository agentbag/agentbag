import { createLink } from "@tanstack/react-router"
import { buttonVariants } from "@workspace/ui/components/button"
import { cn } from "@workspace/ui/lib/utils"
import type { VariantProps } from "class-variance-authority"
import type { ComponentProps } from "react"

/** The same for an address outside the app. */
export function ButtonAnchor({
  className,
  variant,
  size,
  ...props
}: ComponentProps<"a"> & VariantProps<typeof buttonVariants>) {
  return (
    <a
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

/** Looks like a button and stays a link, for the eye and for a screen reader. */
export const ButtonLink = createLink(ButtonAnchor)
