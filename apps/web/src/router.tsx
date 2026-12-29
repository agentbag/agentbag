import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createRouter as createTanStackRouter } from "@tanstack/react-router"
import { createIsomorphicFn } from "@tanstack/react-start"
import { ErrorPage, NotFoundPage } from "./components/status-page"
import { routeTree } from "./routeTree.gen"

/** Marks the scripts of one answer as ours, for pages that send a script policy. */
const newNonce = createIsomorphicFn().server(() => ({
  nonce: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString(
    "base64"
  ),
}))

export function getRouter() {
  // One per request on the server, so nobody sees another person's data.
  const queryClient = new QueryClient({
    defaultOptions: { queries: { staleTime: 30_000 } },
  })
  const router = createTanStackRouter({
    routeTree,
    context: { queryClient },
    ssr: newNonce(),

    scrollRestoration: true,
    defaultPreload: "intent",
    defaultPreloadStaleTime: 0,
    defaultErrorComponent: ErrorPage,
    defaultNotFoundComponent: NotFoundPage,
    // biome-ignore lint/correctness/noComponentHookFactories: a router is made once, and this belongs to its query client.
    Wrap: ({ children }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  })

  return router
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}
