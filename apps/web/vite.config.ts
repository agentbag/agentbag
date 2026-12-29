import { existsSync } from "node:fs"
import { join } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import { tanstackStart } from "@tanstack/react-start/plugin/vite"
import viteReact from "@vitejs/plugin-react"
import { nitro } from "nitro/vite"
import { defineConfig } from "vite"

// The open source tree has no billing, and so no such file.
const billing = existsSync(
  join(import.meta.dirname, "src/server/billing/route.ts")
)
  ? [
      {
        route: "/api/webhooks/whop",
        method: "POST" as const,
        handler: "./src/server/billing/route.ts",
      },
    ]
  : []

// Nor the public site, which answers agents before the framework does. Its path
// starts in `src`.
const publicSite = "server/agent-web/server.ts"
const entry = existsSync(join(import.meta.dirname, "src", publicSite))
  ? { server: { entry: publicSite } }
  : {}

export default defineConfig({
  resolve: { tsconfigPaths: true },
  plugins: [
    tailwindcss(),
    tanstackStart(entry),
    nitro({
      plugins: [
        "./src/server/nitro/check-settings.ts",
        "./src/server/nitro/jobs.ts",
        "./src/server/nitro/exit-on-close.ts",
      ],
      handlers: [
        {
          route: "/api/events",
          method: "GET",
          // Asking for the headers alone would leave a stream open.
          head: false,
          handler: "./src/server/live/route.ts",
        },
        ...billing,
      ],
    }),
    viteReact(),
  ],
})
