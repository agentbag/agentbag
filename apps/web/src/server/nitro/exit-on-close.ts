import { definePlugin } from "nitro"

/**
 * Ends the process once the server has closed after SIGTERM. The idle
 * connections of the database pool would keep it alive until it is killed.
 */
export default definePlugin((nitroApp) => {
  if (import.meta.dev) return
  nitroApp.hooks.hook("close", () => process.exit(0))
})
