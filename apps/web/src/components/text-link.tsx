import { createLink } from "@tanstack/react-router"
import { cn } from "cn"
import type { ComponentProps } from "react"

/** The same link to an address the router does not know. */
export function TextAnchor({ className, ...props }: ComponentProps<"a">) {
  return (
    <a
      className={cn(
        // The padding is for fingers; the margin takes it back from the layout.
        "-my-3 rounded-sm py-3 font-medium text-link underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50",
        className
      )}
      {...props}
    />
  )
}

/** A link inside text. */
export const TextLink = createLink(TextAnchor)
