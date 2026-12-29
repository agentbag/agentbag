import { isRedirect } from "@tanstack/react-router"
import { useSignInAgain } from "./sign-in-again"

export const NO_ANSWER = "The server did not answer as it should. Try again."

/**
 * Runs a call to the server from a button. `null` when it failed; a session
 * that ended leads to the sign-in page.
 */
export function useAction() {
  const signInAgain = useSignInAgain()
  return async <T>(call: Promise<T>): Promise<{ answer: T } | null> => {
    try {
      return { answer: await call }
    } catch (error) {
      if (isRedirect(error)) await signInAgain()
      return null
    }
  }
}
