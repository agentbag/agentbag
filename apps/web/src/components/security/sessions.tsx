import { useQuery, useQueryClient } from "@tanstack/react-query"
import { MonitorIcon } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import { useConfirmIdentity } from "@/components/auth/confirm-identity"
import { ProgressButton } from "@/components/form"
import { Badge } from "@/components/reui/badge"
import { authClient } from "@/lib/auth-client"
import { describeBrowser } from "@/lib/describe-browser"
import { formatDateTime } from "@/lib/format"
import { ask, needsSignIn } from "@/lib/problem"
import { QueryProblem, sessionsQuery } from "@/lib/queries"
import { Row, RowSkeleton, RowsProblem, Section } from "./section"

export function SessionsSection({ sessionId }: { sessionId: string }) {
  const queryClient = useQueryClient()
  const confirmIdentity = useConfirmIdentity()
  const { data, error, refetch } = useQuery(sessionsQuery)
  /** What is being signed out: a session's id, or all the others. */
  const [ending, setEnding] = useState<string | "others" | null>(null)

  const sessions =
    data &&
    [...data].sort(
      (a, b) =>
        Number(b.id === sessionId) - Number(a.id === sessionId) ||
        b.updatedAt.getTime() - a.updatedAt.getTime()
    )
  const tooOld = error instanceof QueryProblem && needsSignIn(error.problem)

  const end = async (which: string, call: Parameters<typeof ask>[0]) => {
    setEnding(which)
    const { problem } = await ask(call)
    await queryClient.invalidateQueries({ queryKey: ["sessions"] })
    setEnding(null)
    if (problem)
      toast.error("Still signed in", { description: problem.message })
  }

  return (
    <Section
      title={<h2>Signed-in browsers</h2>}
      description="Sign out what you do not recognise."
      action={
        sessions &&
        sessions.length > 1 && (
          <ProgressButton
            type="button"
            variant="outline"
            busy={ending === "others"}
            disabled={ending !== null}
            onClick={() => end("others", authClient.revokeOtherSessions())}
          >
            Sign out others
          </ProgressButton>
        )
      }
    >
      {error && !sessions && (
        <RowsProblem
          message={
            tooOld
              ? "You signed in a while ago. Confirm it's you to see the list."
              : error.message
          }
          action={tooOld ? "Confirm" : "Try again"}
          onAction={async () => {
            if (!tooOld || (await confirmIdentity())) void refetch()
          }}
        />
      )}
      {!error && !sessions && <RowSkeleton />}
      {sessions?.map((session) => (
        <Row
          key={session.id}
          icon={<MonitorIcon />}
          title={
            <>
              {describeBrowser(session.userAgent)}
              {session.id === sessionId && (
                <Badge variant="outline">This browser</Badge>
              )}
            </>
          }
          meta={
            <>
              <span>Signed in {formatDateTime(session.createdAt)}</span>
              {session.ipAddress && (
                <>
                  <span
                    aria-hidden
                    className="size-1 shrink-0 rounded-full bg-muted-foreground/40 max-sm:hidden"
                  />
                  <span className="break-all">{session.ipAddress}</span>
                </>
              )}
            </>
          }
        >
          {session.id !== sessionId && (
            <ProgressButton
              type="button"
              variant="ghost"
              busy={ending === session.id}
              disabled={ending !== null}
              onClick={() =>
                end(
                  session.id,
                  authClient.revokeSession({ token: session.token })
                )
              }
            >
              Sign out
            </ProgressButton>
          )}
        </Row>
      ))}
    </Section>
  )
}
