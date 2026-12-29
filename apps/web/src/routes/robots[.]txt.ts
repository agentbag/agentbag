import { createFileRoute } from "@tanstack/react-router"
import { PRIVATE_PATHS } from "@/lib/robots"
import { settings } from "@/server/settings"

/**
 * Each private address is closed by itself and with what is under it. A plain
 * "/bag" would also close the public page of somebody called "bagels".
 */
const publicSite = () => [
  "User-agent: *",
  ...PRIVATE_PATHS.flatMap((path) => [
    `Disallow: ${path}$`,
    `Disallow: ${path}?`,
    `Disallow: ${path}/`,
  ]),
  "",
  `Sitemap: ${settings.origin}/sitemap.xml`,
  "",
]

/** Somebody's own server has nothing for search engines. */
const ownServer = ["User-agent: *", "Disallow: /", ""]

export const Route = createFileRoute("/robots.txt")({
  server: {
    handlers: {
      GET: () => {
        const lines = settings.selfHosted ? ownServer : publicSite()
        return new Response(lines.join("\n"), {
          headers: { "content-type": "text/plain; charset=utf-8" },
        })
      },
    },
  },
})
