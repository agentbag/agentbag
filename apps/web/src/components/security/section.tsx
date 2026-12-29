import { Button } from "@workspace/ui/components/button"
import { Skeleton } from "@workspace/ui/components/skeleton"
import { CircleAlertIcon } from "lucide-react"
import type { ReactNode } from "react"
import { Alert, AlertAction, AlertDescription } from "@/components/reui/alert"
import {
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"

/** One group of settings: what it is, its main action, and its panels. */
export function Section({
  title,
  description,
  action,
  children,
}: {
  title: ReactNode
  description: ReactNode
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <Frame stacked spacing="default">
      <FrameHeader className="flex-row items-center justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-0.5">
          <FrameTitle className="flex items-center gap-2">{title}</FrameTitle>
          <FrameDescription>{description}</FrameDescription>
        </div>
        {action}
      </FrameHeader>
      {children}
    </Frame>
  )
}

/** One passkey or one session. */
export function Row({
  icon,
  title,
  meta,
  children,
}: {
  icon: ReactNode
  title: ReactNode
  meta: ReactNode
  children?: ReactNode
}) {
  return (
    <FramePanel className="flex min-h-15 items-center gap-3 py-2">
      <span className="text-muted-foreground *:size-4">{icon}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 font-medium text-sm">
          {title}
        </div>
        <div className="flex flex-wrap items-center gap-x-2 text-muted-foreground text-xs">
          {meta}
        </div>
      </div>
      {children && <div className="flex shrink-0 gap-1">{children}</div>}
    </FramePanel>
  )
}

/** The clause under a section's title, when it is not known yet. */
export function ClauseSkeleton() {
  return <Skeleton className="my-0.5 h-4 w-56 max-w-full" />
}

export function RowSkeleton() {
  return (
    <Row
      icon={<Skeleton />}
      title={<Skeleton className="h-4 w-36" />}
      meta={<Skeleton className="h-3 w-48" />}
    />
  )
}

/** A list that did not load, with the way to load it again. */
export function RowsProblem({
  message,
  action,
  onAction,
}: {
  message: string
  action: string
  onAction: () => void
}) {
  return (
    <FramePanel>
      <Alert variant="destructive">
        <CircleAlertIcon />
        <AlertDescription className="text-foreground">
          {message}
        </AlertDescription>
        <AlertAction>
          <Button type="button" variant="outline" size="sm" onClick={onAction}>
            {action}
          </Button>
        </AlertAction>
      </Alert>
    </FramePanel>
  )
}
