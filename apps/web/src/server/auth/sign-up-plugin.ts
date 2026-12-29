import { PRODUCT_NAME } from "@agentbag/contract"
import type { AuthContext, BetterAuthPlugin } from "better-auth"
import { APIError, createAuthMiddleware, isAPIError } from "better-auth/api"
import { z } from "zod"
import { type Mail, sendMail } from "../mail"
import { newCredential } from "../services/credentials"
import { settings } from "../settings"
import { isForFirstOnly, makeFirstAccount } from "./sign-up"

const LINK_SECONDS = 60 * 60

const PATH = "/sign-up/email"
const matcher = ({ path }: { path?: string }) => path === PATH

/** The addresses of our own pages. Nothing a caller sends gets into a mail. */
const page = (path: string, token: string) =>
  `${settings.origin}${path}?token=${encodeURIComponent(token)}`

type Addressee = { email: string; emailVerified: boolean }

/** The mail with a link to choose a password, for the first or a later time. */
export function passwordMail(user: Addressee, token: string): Mail {
  if (user.emailVerified) {
    return {
      kind: "reset_password",
      to: user.email,
      subject: `Reset your ${PRODUCT_NAME} password`,
      text: `Choose a new password here:\n\n${page("/reset-password", token)}\n\nThe link works for one hour. A new password signs you out everywhere and removes your passkeys. If you did not ask for it, ignore this mail: your password stays as it is.`,
    }
  }
  return {
    kind: "set_password",
    to: user.email,
    subject: `Set your ${PRODUCT_NAME} password`,
    text: `Confirm that this address is yours and choose a password:\n\n${page("/set-password", token)}\n\nThe link works for one hour. If you did not sign up, ignore this mail.`,
  }
}

function accountExistsMail(to: string): Mail {
  return {
    kind: "account_exists",
    to,
    subject: `You already have an ${PRODUCT_NAME} account`,
    text: `Somebody signed up for ${PRODUCT_NAME} with this address, which already has an account.\n\nSign in: ${settings.origin}/sign-in\nForgot your password: ${settings.origin}/forgot-password\n\nIf it was not you, ignore this mail: nothing changed.`,
  }
}

/** The link to choose a password, or a word that there is an account. */
async function mailLink(
  internalAdapter: AuthContext["internalAdapter"],
  email: string
) {
  const user = (await internalAdapter.findUserByEmail(email))?.user
  if (!user) return
  if (user.emailVerified) return sendMail(accountExistsMail(user.email))
  const token = newCredential()
  // The form in which Better Auth's own reset looks it up.
  await internalAdapter.createVerificationValue({
    identifier: `reset-password:${token}`,
    value: user.id,
    expiresAt: new Date(Date.now() + LINK_SECONDS * 1000),
  })
  await sendMail(passwordMail(user, token))
}

const Email = z.email().toLowerCase()

const SIGNED_UP = { status: true }
const INVALID_EMAIL = { code: "INVALID_EMAIL", message: "Invalid email" }
const SIGN_UP_CLOSED = {
  code: "EMAIL_PASSWORD_SIGN_UP_DISABLED",
  message: "Sign-up is closed on this server",
}

/**
 * Signing up takes an email address and nothing else. The password is chosen
 * behind a mailed link, so nobody can prepare an account for the address of
 * somebody else and wait for them to confirm it.
 */
export const signUpPlugin = () =>
  ({
    id: "sign-up",
    hooks: {
      before: [
        {
          matcher,
          // Better Auth wants a name and a password. These win over whatever
          // the caller sent, and nobody ever sees the password.
          handler: createAuthMiddleware(async (ctx) => {
            if (isForFirstOnly) {
              const { data: email } = Email.safeParse(ctx.body?.email)
              if (!email) throw new APIError("BAD_REQUEST", INVALID_EMAIL)
              // Not left to Better Auth, which would make one for everybody
              // who asks at the same moment.
              if (!(await makeFirstAccount(email))) {
                throw new APIError("BAD_REQUEST", SIGN_UP_CLOSED)
              }
              const { internalAdapter } = ctx.context
              await ctx.context.runInBackgroundOrAwait(
                mailLink(internalAdapter, email)
              )
              return SIGNED_UP
            }
            return {
              context: { body: { name: "", password: newCredential() } },
            }
          }),
        },
      ],
      after: [
        {
          matcher,
          handler: createAuthMiddleware(async (ctx) => {
            const { returned, internalAdapter } = ctx.context
            const email = String(ctx.body.email).toLowerCase()
            const find = async () =>
              (await internalAdapter.findUserByEmail(email))?.user

            if (isAPIError(returned)) {
              if (returned.body?.code !== "FAILED_TO_CREATE_USER") return
              // Another sign-up with this address was faster, or it is a fault.
              if (!(await find())) throw new APIError("INTERNAL_SERVER_ERROR")
            }

            // After the answer, which is the same for every address.
            await ctx.context.runInBackgroundOrAwait(
              mailLink(internalAdapter, email)
            )
            return Response.json(SIGNED_UP)
          }),
        },
      ],
    },
  }) satisfies BetterAuthPlugin
