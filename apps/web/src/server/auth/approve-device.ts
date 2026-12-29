import { and, eq } from "drizzle-orm"
import { db } from "../db"
import { session } from "../db/schema"
import { lockAccount } from "../services/accounts"
import { approve } from "../services/deviceGrants"
import { ServiceError } from "../services/errors"
import { auth, RECENT_SIGN_IN_SECONDS } from "./index"

/** Approves a machine for the account whose session these headers carry. */
export async function approveFromBrowser(
  headers: Headers,
  userCode: string
): Promise<{
  status: "approved" | "expired" | "sign_in_required" | "rate_limited"
}> {
  const current = await auth.api.getSession({ headers })
  if (!current) return { status: "sign_in_required" }
  const accountId = current.user.id
  try {
    return await db.transaction(async (tx) => {
      // Read again under the lock: a password reset may just have ended it.
      await lockAccount(accountId, tx)
      const [live] = await tx
        .select({ createdAt: session.createdAt })
        .from(session)
        .where(
          and(eq(session.id, current.session.id), eq(session.userId, accountId))
        )
      const since = Date.now() - RECENT_SIGN_IN_SECONDS * 1000
      if (!live || live.createdAt.getTime() <= since) {
        return { status: "sign_in_required" }
      }
      const approved = await approve(accountId, userCode, tx)
      return { status: approved ? "approved" : "expired" }
    })
  } catch (error) {
    if (error instanceof ServiceError && error.code === "rate_limited") {
      return { status: "rate_limited" }
    }
    throw error
  }
}
