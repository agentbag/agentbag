import { PRODUCT_NAME } from "@agentbag/contract"
import { createFileRoute } from "@tanstack/react-router"

const manifest = {
  name: PRODUCT_NAME,
  short_name: PRODUCT_NAME,
  start_url: "/",
  display: "browser",
  background_color: "#ffffff",
  icons: [192, 512].map((size) => ({
    src: `/icon-${size}.png`,
    sizes: `${size}x${size}`,
    type: "image/png",
  })),
}

export const Route = createFileRoute("/site.webmanifest")({
  server: {
    handlers: {
      GET: () =>
        new Response(JSON.stringify(manifest), {
          headers: { "content-type": "application/manifest+json" },
        }),
    },
  },
})
