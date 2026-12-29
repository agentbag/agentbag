import { isRedirect } from "@tanstack/react-router"
import { Button } from "@workspace/ui/components/button"
import { Skeleton } from "@workspace/ui/components/skeleton"
import { CircleAlertIcon } from "lucide-react"
import { type ReactNode, useEffect, useState } from "react"
import { Alert, AlertAction, AlertDescription } from "@/components/reui/alert"
import { useSignInAgain } from "@/lib/sign-in-again"

/** Something that did not load, with the way to load it again. */
export function LoadProblem({
  error,
  what,
  onRetry,
}: {
  error: Error
  what: string
  onRetry: () => void
}) {
  const signInAgain = useSignInAgain()
  const isSignedOut = isRedirect(error)
  useEffect(() => {
    if (isSignedOut) void signInAgain()
  }, [isSignedOut, signInAgain])
  if (isSignedOut) return null
  return (
    <Alert variant="destructive">
      <CircleAlertIcon />
      <AlertDescription className="text-foreground">
        {what} did not load.
      </AlertDescription>
      <AlertAction>
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          Try again
        </Button>
      </AlertAction>
    </Alert>
  )
}

/**
 * Short facts with a dot between two of them. Each has its dot in front, and the
 * one at the start of a line falls outside the box, so no line ends in a dot.
 */
export function Facts({
  facts,
}: {
  facts: { key: string; node: ReactNode }[]
}) {
  return (
    <span className="block min-w-0 overflow-x-clip">
      <span className="-ms-5 flex flex-wrap items-center gap-y-0.5">
        {facts.map(({ key, node }) => (
          <span
            key={key}
            className="relative min-w-0 ps-5 before:absolute before:start-2 before:top-1/2 before:size-1 before:-translate-y-1/2 before:rounded-full before:bg-muted-foreground/40"
          >
            {node}
          </span>
        ))}
      </span>
    </span>
  )
}

export function CodeSkeleton() {
  return (
    <div className="flex flex-col gap-2 p-4" role="status" aria-label="Loading">
      {["w-1/3", "w-3/4", "w-2/3", "w-1/2"].map((width) => (
        <Skeleton key={width} className={`h-4 ${width}`} />
      ))}
    </div>
  )
}

/** Keeps what a sheet shows while the sheet slides out. */
export function useLastShown<T>(value: T | undefined) {
  const [last, setLast] = useState(value)
  if (value !== undefined && value !== last) setLast(value)
  return value ?? last
}
