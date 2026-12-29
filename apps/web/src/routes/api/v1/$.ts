import { createFileRoute } from "@tanstack/react-router"
import { api } from "@/server/api/v1"

export const Route = createFileRoute("/api/v1/$")({
  server: {
    handlers: {
      ANY: ({ request }) => api.fetch(request),
    },
  },
})
