import { useQueryClient } from "@tanstack/react-query"
import { isRedirect, useRouter } from "@tanstack/react-router"
import { useEffect, useRef, useState } from "react"
import { QueryProblem } from "@/lib/queries"
import { useSignInAgain } from "@/lib/sign-in-again"
import { currentSession } from "@/server/functions/account"

const isSignedOut = (error: unknown) =>
  isRedirect(error) ||
  (error instanceof QueryProblem && error.problem.code === "UNAUTHORIZED")

/**
 * Asks the server who is signed in after each click that leads somewhere, and when
 * an answer says that nobody is. No click waits for it. Without a session
 * the screen gives way to the sign-in page, whatever it still holds; with another
 * account the page loads anew, so nothing of this one stays in memory.
 *
 * `paused` while the person signs in again on top of the screen: halfway through
 * two-step login there is no session.
 */
export function useSessionWatch(userId: string, paused: boolean) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const signInAgain = useSignInAgain()
  // The router may learn of another account first. What is on screen is still of this one.
  const [openedFor] = useState(userId)
  const isPaused = useRef(paused)
  useEffect(() => {
    isPaused.current = paused
  }, [paused])

  useEffect(() => {
    let left = false
    const check = async () => {
      if (isPaused.current) return
      // No answer says nothing about the session, and the server guards the data.
      const session = await currentSession().catch(() => undefined)
      if (left || isPaused.current || session === undefined) return
      if (!session) return signInAgain()
      if (session.user.id !== openedFor) window.location.reload()
    }
    const stops = [
      router.subscribe("onResolved", () => void check()),
      queryClient.getQueryCache().subscribe((event) => {
        if (event.type !== "updated" || event.action.type !== "error") return
        if (isSignedOut(event.action.error)) void check()
      }),
    ]
    return () => {
      left = true
      for (const stop of stops) stop()
    }
  }, [openedFor, router, queryClient, signInAgain])
}
