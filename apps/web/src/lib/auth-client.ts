import { passkeyClient } from "@better-auth/passkey/client"
import { twoFactorClient } from "better-auth/client/plugins"
import { createAuthClient } from "better-auth/react"

export const authClient = createAuthClient({
  // The router moves between pages. The default plugin would do it too.
  disableDefaultFetchPlugins: true,
  plugins: [passkeyClient(), twoFactorClient()],
})
