import { createFileRoute, Outlet } from "@tanstack/react-router"
import { ConfirmIdentityProvider } from "@/components/auth/confirm-identity"
import { AppShell } from "@/components/shell/app-shell"
import { requireSession } from "@/lib/guards"
import { NO_INDEX } from "@/lib/robots"
import { serverInfo } from "@/server/functions/server-info"

export const Route = createFileRoute("/_app")({
  // A loader, not `beforeLoad`: that one makes every click wait for the server,
  // also a click that only opens or closes something. Here only the first visit
  // waits. `useSessionWatch` asks again on each later click, behind the screen.
  loader: async ({ location }) => {
    const [guarded, server] = await Promise.all([
      requireSession({ location }),
      serverInfo(),
    ])
    return { ...guarded, server }
  },
  // Whoever signs in next does not see the account from before.
  gcTime: 0,
  head: () => ({ meta: [NO_INDEX] }),
  component: App,
})

function App() {
  const { user, hasMcpCatalog } = Route.useLoaderData().session
  return (
    <ConfirmIdentityProvider user={user}>
      <AppShell email={user.email} hasMcpCatalog={hasMcpCatalog}>
        <Outlet />
      </AppShell>
    </ConfirmIdentityProvider>
  )
}
