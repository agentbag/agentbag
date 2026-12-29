import { createFileRoute } from "@tanstack/react-router"
import { mcpPictureResponse } from "@/server/mcp-picture-route"

export const Route = createFileRoute("/api/mcp-picture")({
  server: {
    handlers: {
      GET: ({ request }) => mcpPictureResponse(request),
    },
  },
})
