import { createServerFn } from "@tanstack/react-start"
import { getRequestHeaders } from "@tanstack/react-start/server"
import { z } from "zod"
import { auth } from "../auth"
import { deleteFromBrowser } from "../auth/delete-account"
import { maySignUp } from "../auth/sign-up"
import * as audit from "../services/audit"
import { settings } from "../settings"
import { hideFaults } from "./faults"
import { signedInAccount } from "./signed-in"

/** Who is signed in, or `null` for a guest. */
export const currentSession = createServerFn().handler(
  hideFaults(async () => {
    const current = await auth.api.getSession({ headers: getRequestHeaders() })
    if (!current) return null
    const { user, session } = current
    return {
      sessionId: session.id,
      /** Whether this server has a catalogue of MCP servers. */
      hasMcpCatalog: settings.mcpRegistryUrl !== null,
      user: {
        id: user.id,
        email: user.email,
        twoFactorEnabled: Boolean(user.twoFactorEnabled),
      },
    }
  })
)

export type CurrentSession = NonNullable<
  Awaited<ReturnType<typeof currentSession>>
>

/** What the forms need to know about the server's rules. */
export const accountRules = createServerFn().handler(
  hideFaults(async () => {
    const turnstileSiteKey = process.env.TURNSTILE_SITE_KEY || null
    // With the secret key alone every sign-up is refused: nobody sees a check.
    const canPassCheck =
      !settings.turnstileSecretKey || turnstileSiteKey !== null
    return {
      selfHosted: settings.selfHosted !== null,
      /** `false` on a self-hosted server without a mail account. */
      sendsMail: !settings.selfHosted || settings.smtp !== null,
      signUpOpen: canPassCheck && (await maySignUp()),
      turnstileSiteKey: settings.turnstileSecretKey ? turnstileSiteKey : null,
      minPasswordLength: auth.options.emailAndPassword.minPasswordLength,
    }
  })
)

/** Who got into the account and what changed about that, newest first. */
export const recentActivity = createServerFn().handler(
  hideFaults(async () => audit.recentSecurity(await signedInAccount()))
)

export type SecurityEvent = Awaited<ReturnType<typeof recentActivity>>[number]

/** Deletes the signed-in account. `email` is typed to confirm it. */
export const deleteAccount = createServerFn({ method: "POST" })
  .validator(z.strictObject({ email: z.string().max(320) }))
  .handler(
    hideFaults(({ data }) => deleteFromBrowser(getRequestHeaders(), data.email))
  )
