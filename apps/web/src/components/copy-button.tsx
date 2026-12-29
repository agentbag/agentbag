import { Button } from "@workspace/ui/components/button"
import { CheckIcon, CopyIcon } from "lucide-react"
import { type ComponentProps, useEffect, useState } from "react"
import { toast } from "sonner"

/** Copies a text and says so on the button. Without children it is an icon. */
export function CopyButton({
  text,
  label,
  children,
  ...props
}: ComponentProps<typeof Button> & { text: string; label: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])

  return (
    <Button
      type="button"
      variant="outline"
      size={children ? "default" : "icon"}
      aria-label={copied ? "Copied" : label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          setCopied(true)
        } catch {
          toast.error("Copying is blocked", {
            description: "Select the text and copy it by hand.",
          })
        }
      }}
      {...props}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
      {children && (copied ? "Copied" : children)}
    </Button>
  )
}
