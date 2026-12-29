import { PRODUCT_NAME } from "@agentbag/contract"
import type { QueryClient } from "@tanstack/react-query"
import {
  createRootRouteWithContext,
  HeadContent,
  Scripts,
  useRouter,
} from "@tanstack/react-router"
import { Toaster } from "@workspace/ui/components/sonner"
import appCss from "@workspace/ui/globals.css?url"
import { ThemeProvider } from "next-themes"

export const Route = createRootRouteWithContext<{
  queryClient: QueryClient
}>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: PRODUCT_NAME },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "icon", href: "/favicon.ico", sizes: "32x32" },
      { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
      {
        rel: "manifest",
        href: "/site.webmanifest",
        // Sent with the login of a site behind a password, which browsers leave out.
        crossOrigin: "use-credentials",
      },
    ],
  }),
  shellComponent: RootDocument,
})

function RootDocument({ children }: { children: React.ReactNode }) {
  const { ssr } = useRouter().options
  return (
    // The theme script sets the class before React takes over.
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body>
        <ThemeProvider
          attribute="class"
          disableTransitionOnChange
          nonce={ssr?.nonce}
        >
          {/* Base UI popups need the app in its own stacking context. */}
          <div className="isolate">{children}</div>
          <Toaster />
        </ThemeProvider>
        <Scripts />
      </body>
    </html>
  )
}
