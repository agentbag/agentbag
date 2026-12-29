import { and, eq, gte, sql } from "drizzle-orm"
import { db } from "../db"
import {
  auditEvent,
  deviceGrant,
  passkey,
  session,
  user,
  verification,
} from "../db/schema"
import { sendNotice } from "../mail"
import { lockAccount } from "../services/accounts"
import * as audit from "../services/audit"
import { forget } from "../services/rateLimits"
import { passwordKey } from "./password-delay"

/** Tells a reset from a change by somebody who was signed in. */
const BY_MAIL = "mailed link"

/**
 * Runs once a mailed link was used to set a password. Whoever holds the mailbox
 * owns the account, so everything else that opens it ends here: somebody who
 * got in before must not stay in. Machines keep their credential; the owner
 * sees them in the dashboard.
 */
export async function takeBackAccount(
  accountId: string,
  ipAddress: string | null
) {
  const reset = await db.transaction(async (tx) => {
    const owner = await lockAccount(accountId, tx)
    if (!owner) return null
    await tx.delete(passkey).where(eq(passkey.userId, accountId))
    await tx.delete(session).where(eq(session.userId, accountId))
    // Other mailed links, sign-ins that wait for their second step, and
    // browsers that may skip it: Better Auth keeps the account's id in each.
    await tx.delete(verification).where(eq(verification.value, accountId))
    await tx
      .delete(deviceGrant)
      .where(
        and(
          eq(deviceGrant.accountId, accountId),
          eq(deviceGrant.state, "approved")
        )
      )
    await tx
      .update(user)
      .set({ emailVerified: true })
      .where(eq(user.id, accountId))
    await forget(passwordKey(owner.email), tx)
    // The first password of a new account is no change.
    if (owner.emailVerified) {
      const about = { details: { by: BY_MAIL }, ipAddress }
      await audit.record(accountId, "password_changed", about, tx)
    }
    return owner
  })
  if (reset?.emailVerified) sendNotice(reset.email, "password_changed")
}

/**
 * Whether a password change or reset overtook a request that began at this
 * time. The request may have passed its check with the old password, or with a
 * passkey that is gone, and must then not leave anything behind.
 */
export function isOvertaken(
  accountId: string,
  began: Date,
  { passkeyUsed, resetsOnly }: { passkeyUsed?: string; resetsOnly?: boolean }
) {
  return db.transaction(async (tx) => {
    // Waits for a reset that is under way.
    await lockAccount(accountId, tx)
    if (passkeyUsed) {
      // A passkey can be read until the reset takes effect, which is a little
      // after the time in its event.
      const [found] = await tx
        .select({ id: passkey.id })
        .from(passkey)
        .where(
          and(
            eq(passkey.userId, accountId),
            eq(passkey.credentialID, passkeyUsed)
          )
        )
      if (!found) return true
    }
    const changes = await tx
      .select({ id: auditEvent.id })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.accountId, accountId),
          eq(auditEvent.kind, "password_changed"),
          gte(auditEvent.createdAt, began),
          resetsOnly
            ? sql`${auditEvent.details}->>'by' = ${BY_MAIL}`
            : undefined
        )
      )
      .limit(1)
    return changes.length > 0
  })
}
