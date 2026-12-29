import { and, eq } from "drizzle-orm"
import { type Stopped, stopPayments } from "../billing/door"
import { db } from "../db"
import { session } from "../db/schema"
import { lockAccount, remove } from "../services/accounts"
import { forget } from "../services/rateLimits"
import { auth } from "./index"
import { passwordKey } from "./password-delay"

/** The person proves who they are for this alone, and right before it. */
const CONFIRMED_SECONDS = 2 * 60

export type DeleteOutcome =
  | { status: "deleted" }
  | {
      status: /** Nobody is signed in, or that was too long ago. */
        | "sign_in_required"
        /** What was typed is not the account's address. */
        | "not_confirmed"
        /** Whop may still charge for something, so nothing was deleted. */
        | "payments_go_on"
        /** The payments are stopped, and the account could not be deleted. */
        | "failed"
      /** The account is there, and this is what Whop has stopped already. */
      stopped: Stopped
    }

/**
 * Deletes the account whose session these headers carry. `email` is what the
 * person typed to confirm it.
 */
export async function deleteFromBrowser(
  headers: Headers,
  email: string
): Promise<DeleteOutcome> {
  const current = await auth.api.getSession({ headers })
  if (!current) return { status: "sign_in_required", stopped: null }
  const { id: sessionId, createdAt } = current.session
  const since = Date.now() - CONFIRMED_SECONDS * 1000
  if (createdAt.getTime() <= since) {
    return { status: "sign_in_required", stopped: null }
  }
  const accountId = current.user.id
  if (email.trim().toLowerCase() !== current.user.email.toLowerCase()) {
    return { status: "not_confirmed", stopped: null }
  }

  const { complete, stopped } = await stopPayments(accountId)
  if (!complete) return { status: "payments_go_on", stopped }
  try {
    const isDeleted = await db.transaction(async (tx) => {
      // Read again under the lock: a password reset may just have ended it.
      const owner = await lockAccount(accountId, tx)
      const [live] = await tx
        .select({ id: session.id })
        .from(session)
        .where(and(eq(session.id, sessionId), eq(session.userId, accountId)))
      if (!owner || !live) return false
      await remove(accountId, tx)
      await forget(passwordKey(owner.email), tx)
      return true
    })
    if (isDeleted) return { status: "deleted" }
    return { status: "sign_in_required", stopped }
  } catch (error) {
    console.error("An account was not deleted:", error)
    return { status: "failed", stopped }
  }
}
