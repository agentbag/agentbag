import type { BetterAuthPlugin } from "better-auth"
import { APIError, createAuthMiddleware, isAPIError } from "better-auth/api"
import { deleteSessionCookie } from "better-auth/cookies"
import { and, eq, like } from "drizzle-orm"
import { clientAddress } from "../client-address"
import { db } from "../db"
import { type AuditKind, account, passkey, verification } from "../db/schema"
import { isNotice, sendNotice } from "../mail"
import { record } from "../services/audit"
import { isOvertaken } from "./reset"

/** The requests that end in a session, and how the person proved who they are. */
const SIGN_INS: Record<string, string> = {
  "/sign-in/email": "password",
  "/two-factor/verify-totp": "password and authenticator app",
  "/two-factor/verify-backup-code": "password and backup code",
  "/passkey/verify-authentication": "passkey",
}

const CHANGES: Record<string, AuditKind> = {
  "/change-password": "password_changed",
  "/two-factor/disable": "two_factor_disabled",
  "/two-factor/generate-backup-codes": "backup_codes_replaced",
  "/passkey/verify-registration": "passkey_added",
  "/passkey/delete-passkey": "passkey_removed",
}

const watched = ({ path }: { path?: string }) =>
  path !== undefined && (path in SIGN_INS || path in CHANGES)

const began = new WeakMap<Request, Date>()

/** Takes back what a request did that a password reset overtook. */
async function undo(
  ctx: Parameters<Parameters<typeof createAuthMiddleware>[0]>[0],
  accountId: string,
  change?: AuditKind
) {
  const { newSession, returned, internalAdapter } = ctx.context
  if (change === "passkey_added") {
    const { id } = returned as { id: string }
    await db.delete(passkey).where(eq(passkey.id, id))
  }
  if (change === "password_changed") {
    // Which of the two passwords was stored last is not known. Without one,
    // the owner asks for another link.
    await db
      .update(account)
      .set({ password: null })
      .where(eq(account.userId, accountId))
  }
  // A second step may have marked this browser as one that can skip it.
  await db
    .delete(verification)
    .where(
      and(
        eq(verification.value, accountId),
        like(verification.identifier, "trust-device-%")
      )
    )
  if (newSession) await internalAdapter.deleteSession(newSession.session.token)
  deleteSessionCookie(ctx)
}

/**
 * Writes sign-ins and security changes to the audit log. It must come after
 * `twoFactor()` in the plugin list: that plugin takes back the session of a
 * password sign-in that still needs its second step.
 */
export const auditPlugin = () =>
  ({
    id: "audit",
    hooks: {
      before: [
        {
          matcher: watched,
          handler: createAuthMiddleware(async ({ request }) => {
            if (request) began.set(request, new Date())
          }),
        },
      ],
      after: [
        {
          matcher: watched,
          handler: createAuthMiddleware(async (ctx) => {
            if (isAPIError(ctx.context.returned)) return
            const ipAddress = ctx.headers ? clientAddress(ctx.headers) : null
            const { newSession, session } = ctx.context

            const change = CHANGES[ctx.path]
            const user = change ? session?.user : newSession?.user
            if (!user) return
            const accountId = user.id

            const since = ctx.request && began.get(ctx.request)
            const passkeyUsed =
              ctx.path === "/passkey/verify-authentication"
                ? String(ctx.body.response.id)
                : undefined
            // Two changes at once are the same person's: the last one counts.
            const resetsOnly = change === "password_changed"
            const about = { passkeyUsed, resetsOnly }
            if (since && (await isOvertaken(accountId, since, about))) {
              await undo(ctx, accountId, change)
              throw new APIError("UNAUTHORIZED", {
                code: "UNAUTHORIZED",
                message: "Sign in again",
              })
            }

            if (change) {
              await record(accountId, change, { ipAddress })
              if (isNotice(change)) sendNotice(user.email, change)
              return
            }
            // With a session already there, the code confirms the setup.
            if (session && ctx.path === "/two-factor/verify-totp") {
              await record(accountId, "two_factor_enabled", { ipAddress })
            } else {
              const details = { method: SIGN_INS[ctx.path] ?? "" }
              await record(accountId, "signed_in", { ipAddress, details })
            }
          }),
        },
      ],
    },
  }) satisfies BetterAuthPlugin
