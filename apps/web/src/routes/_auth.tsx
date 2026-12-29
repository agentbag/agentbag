import { createFileRoute, Outlet } from "@tanstack/react-router"
import { AuthPage } from "@/components/auth/auth-page"
import { NO_INDEX } from "@/lib/robots"
import { serverInfo } from "@/server/functions/server-info"

export const Route = createFileRoute("/_auth")({
  loader: () => serverInfo(),
  // It does not change while the server runs.
  staleTime: Number.POSITIVE_INFINITY,
  head: () => ({ meta: [NO_INDEX] }),
  component: Auth,
})

function Auth() {
  return (
    <AuthPage origin={Route.useLoaderData().origin}>
      <Outlet />
    </AuthPage>
  )
}
