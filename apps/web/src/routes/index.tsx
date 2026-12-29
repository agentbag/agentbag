import { createFileRoute, redirect } from "@tanstack/react-router"
import { currentSession } from "@/server/functions/account"

/** There is no public site: the start page leads to the bag. */
export const Route = createFileRoute("/")({
  loader: async () => {
    throw redirect({ to: (await currentSession()) ? "/bag" : "/sign-in" })
  },
})
