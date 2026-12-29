import { createFileRoute } from "@tanstack/react-router"

/** Your own server has nothing for search engines. */
const LINES = ["User-agent: *", "Disallow: /", ""]

export const Route = createFileRoute("/robots.txt")({
  server: {
    handlers: {
      GET: () =>
        new Response(LINES.join("\n"), {
          headers: { "content-type": "text/plain; charset=utf-8" },
        }),
    },
  },
})
