import { PRODUCT_NAME } from "@agentbag/contract"
import { drizzleAdapter } from "@better-auth/drizzle-adapter"
import { passkey } from "@better-auth/passkey"
import { betterAuth } from "better-auth"
import { captcha } from "better-auth/plugins/captcha"
import { twoFactor } from "better-auth/plugins/two-factor"
import { tanstackStartCookies } from "better-auth/tanstack-start"
import { CLIENT_ADDRESS_HEADER, clientAddress } from "../client-address"
import { db } from "../db"
import * as schema from "../db/schema"
import { sendMail } from "../mail"
import { ensurePersonalBag } from "../services/bags"
import { settings } from "../settings"
import { auditPlugin } from "./audit-plugin"
import { inputPlugin } from "./input-plugin"
import { passwordDelayPlugin } from "./password-delay"
import { takeBackAccount } from "./reset"
import { signUpClosed } from "./sign-up"
import { passwordMail, signUpPlugin } from "./sign-up-plugin"

/** How long after signing in a person may do what needs a recent sign-in. */
export const RECENT_SIGN_IN_SECONDS = 15 * 60

type Options = { turnstileSecretKey: string | null; signUpOpen: boolean }

export function createAuth({ turnstileSecretKey, signUpOpen }: Options) {
  return betterAuth({
    appName: PRODUCT_NAME,
    baseURL: settings.origin,
    secret: settings.authSecret,
    telemetry: { enabled: false },
    database: drizzleAdapter(db, { provider: "pg", schema, transaction: true }),

    emailAndPassword: {
      enabled: true,
      disableSignUp: !signUpOpen,
      // Setting the password through a mailed link is what verifies it.
      requireEmailVerification: true,
      minPasswordLength: 10,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: ({ user, token }) =>
        sendMail(passwordMail(user, token)),
      onPasswordReset: ({ user }, request) =>
        takeBackAccount(
          user.id,
          request ? clientAddress(request.headers) : null
        ),
    },
    // Nothing links to these: see `sign-up-plugin.ts`.
    disabledPaths: ["/verify-email", "/send-verification-email"],

    session: {
      freshAge: RECENT_SIGN_IN_SECONDS,
      // Off, so a session that is ended stops working at once.
      cookieCache: { enabled: false },
    },
    rateLimit: { enabled: true, storage: "database" },
    // `handler.ts` answers and logs what is not a refusal.
    onAPIError: { throw: true },
    advanced: {
      // PostgreSQL makes the ids.
      database: { generateId: "uuid" },
      ipAddress: { ipAddressHeaders: [CLIENT_ADDRESS_HEADER] },
      // Mail goes out after the answer, so its time does not tell whether an
      // address has an account. Better Auth logs a failure.
      backgroundTasks: { handler: (task) => void task },
    },

    databaseHooks: {
      user: {
        create: {
          // A sign-up takes the address only, whatever else was sent.
          before: async () => ({ data: { image: null } }),
          after: async ({ id }) => {
            try {
              await ensurePersonalBag(id)
            } catch (error) {
              // The account exists by now. Its first machine tries again.
              console.error("No bag was made for a new account:", error)
            }
          },
        },
      },
    },

    plugins: [
      inputPlugin(),
      signUpPlugin(),
      passwordDelayPlugin(),
      passkey({
        rpID: new URL(settings.origin).hostname,
        rpName: PRODUCT_NAME,
        origin: settings.origin,
        // A passkey replaces both steps of a sign-in, so the device must check
        // who holds it.
        authenticatorSelection: {
          residentKey: "required",
          userVerification: "required",
        },
      }),
      twoFactor({ issuer: PRODUCT_NAME }),
      ...(turnstileSecretKey
        ? [
            captcha({
              provider: "cloudflare-turnstile",
              secretKey: turnstileSecretKey,
              endpoints: ["/sign-up/email"],
              // A check passed on another site does not count here.
              allowedHostnames: [new URL(settings.origin).hostname],
            }),
          ]
        : []),
      auditPlugin(),
      // Better Auth wants this one last.
      tanstackStartCookies(),
    ],
  })
}

export const auth = createAuth({
  turnstileSecretKey: settings.turnstileSecretKey,
  signUpOpen: !signUpClosed,
})
