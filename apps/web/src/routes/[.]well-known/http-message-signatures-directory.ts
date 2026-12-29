import { createFileRoute } from "@tanstack/react-router"
import { botKeysResponse } from "@/server/bot-auth"

export const Route = createFileRoute(
  "/.well-known/http-message-signatures-directory"
)({
  server: { handlers: { GET: () => botKeysResponse() } },
})
