import type { QueryClient } from "@tanstack/react-query"
import { type ParsedLocation, redirect } from "@tanstack/react-router"
import { currentSession } from "@/server/functions/account"
import { returnPath } from "./return-path"

/** For pages of an account: a guest signs in first and then comes back. */
export async function requireSession({
  location,
}: {
  location: ParsedLocation
}) {
  const session = await currentSession()
  if (!session) {
    throw redirect({ to: "/sign-in", search: { redirect: location.href } })
  }
  return { session }
}

/** For the sign-in pages: who is signed in already goes on. */
export async function requireGuest({
  search,
  context,
}: {
  search: { redirect?: string }
  context: { queryClient: QueryClient }
}) {
  if (await currentSession()) {
    // Another tab signed in, perhaps with another account than this page had.
    context.queryClient.clear()
    throw redirect({ href: returnPath(search.redirect) })
  }
}
