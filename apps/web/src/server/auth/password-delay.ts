import { setTimeout as sleep } from "node:timers/promises"
import type { BetterAuthPlugin } from "better-auth"
import {
  createAuthMiddleware,
  getSessionFromCtx,
  isAPIError,
} from "better-auth/api"
import { forget, hit } from "../services/rateLimits"

const FREE_FAILURES = 5
const WINDOW_SECONDS = 15 * 60
const LONGEST_SECONDS = 30

const SIGN_IN = "/sign-in/email"
/** Routes for a signed-in person that also tell whether a password is right. */
const ASK_AGAIN = new Set([
  "/change-password",
  "/two-factor/enable",
  "/two-factor/disable",
  "/two-factor/generate-backup-codes",
  "/two-factor/get-totp-uri",
])

export const passwordKey = (email: string) => `password:${email.toLowerCase()}`

export function delaySeconds(failures: number) {
  if (failures < FREE_FAILURES) return 0
  return Math.min(2 ** (failures - FREE_FAILURES), LONGEST_SECONDS)
}

const matcher = ({ path = "" }: { path?: string }) =>
  path === SIGN_IN || ASK_AGAIN.has(path)

type Context = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0]

async function emailOf(ctx: Context): Promise<string | undefined> {
  if (ctx.path === SIGN_IN) {
    const email: unknown = ctx.body?.email
    return typeof email === "string" ? email : undefined
  }
  return (await getSessionFromCtx(ctx))?.user.email
}

/**
 * Slows down guessing the password of one account from many addresses. It never
 * locks the account: that would let anybody lock out its owner. An address
 * without an account is slowed down alike, so the delay gives nothing away.
 */
export const passwordDelayPlugin = () =>
  ({
    id: "password-delay",
    hooks: {
      before: [
        {
          matcher,
          handler: createAuthMiddleware(async (ctx) => {
            const email = await emailOf(ctx)
            if (!email) return
            // Counted as a failure first and cleared by success, so guesses
            // sent at once wait longer and longer too.
            const { count } = await hit(passwordKey(email), WINDOW_SECONDS)
            const seconds = delaySeconds(count - 1)
            if (seconds > 0) await sleep(seconds * 1000)
          }),
        },
      ],
      after: [
        {
          matcher,
          handler: createAuthMiddleware(async (ctx) => {
            if (isAPIError(ctx.context.returned)) return
            const email = await emailOf(ctx)
            if (email) await forget(passwordKey(email))
          }),
        },
      ],
    },
  }) satisfies BetterAuthPlugin
