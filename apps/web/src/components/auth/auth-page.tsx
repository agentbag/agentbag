import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@workspace/ui/components/card"
import { TriangleAlertIcon } from "lucide-react"
import { type ReactNode, useSyncExternalStore } from "react"
import { HomeLink } from "@/components/home-link"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { TextAnchor } from "@/components/text-link"

/**
 * The page around the sign-in screens: the logo above one centred card.
 * `origin` is the address the server is set up for, on the pages of a guest:
 * who is signed in came by the right one.
 */
export function AuthPage({
  origin,
  children,
}: {
  origin?: string
  children: ReactNode
}) {
  return (
    <main className="flex min-h-svh flex-col items-center gap-8 px-4 py-10 sm:pt-[16vh]">
      <HomeLink className="h-9 w-auto" />
      <div className="flex w-full max-w-sm flex-col gap-4">
        {origin && <OtherAddress origin={origin} />}
        {children}
      </div>
    </main>
  )
}

const never = () => () => {}

/**
 * A server takes sign-ins and passkeys at one address only. Opened at another
 * one, such as its IP address, the forms would fail without a reason.
 */
function OtherAddress({ origin }: { origin: string }) {
  // The server does not know which address the browser shows.
  const here = useSyncExternalStore(
    never,
    () => window.location.origin,
    () => origin
  )
  if (here === origin) return null
  const { pathname, search } = window.location
  return (
    <Alert variant="warning">
      <TriangleAlertIcon />
      <AlertTitle>Signing in does not work at this address</AlertTitle>
      <AlertDescription>
        <p className="wrap-anywhere">
          This server is set up for {origin}, and you opened it at {here}.
        </p>
        <TextAnchor href={`${origin}${pathname}${search}`}>
          Open it at {origin}
        </TextAnchor>
      </AlertDescription>
    </Alert>
  )
}

export function AuthCard({
  title,
  description,
  footer,
  children,
}: {
  title: string
  description?: ReactNode
  footer?: ReactNode
  children?: ReactNode
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1>{title}</h1>
        </CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      {children && (
        <CardContent className="flex flex-col gap-5">{children}</CardContent>
      )}
      {footer && (
        <CardFooter className="justify-center gap-1 text-muted-foreground">
          {footer}
        </CardFooter>
      )}
    </Card>
  )
}
