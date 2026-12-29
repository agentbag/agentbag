import { createFileRoute } from "@tanstack/react-router"
import { handleAuthRequest } from "@/server/auth/handler"

export const Route = createFileRoute("/api/auth/$")({
  server: {
    handlers: {
      ANY: ({ request }) => handleAuthRequest(request),
    },
  },
})
