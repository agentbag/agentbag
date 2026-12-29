import { isNotFound, isRedirect } from "@tanstack/react-router"

/**
 * Wraps the handler of a server function. TanStack Start sends a thrown error
 * to the browser as it is, and ours name tables and queries.
 */
export function hideFaults<Args extends unknown[], Answer>(
  handler: (...args: Args) => Answer | Promise<Answer>
) {
  return async (...args: Args): Promise<Answer> => {
    try {
      return await handler(...args)
    } catch (error) {
      if (isRedirect(error) || isNotFound(error)) throw error
      if (error instanceof Response) throw error
      console.error("A server function failed:", error)
      throw new Error("Something went wrong on our side")
    }
  }
}
