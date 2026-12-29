import { eq } from "drizzle-orm"
import type { Database, Transaction } from "../db"
import { deletedAccount, user, verification } from "../db/schema"
import { hashCredential } from "./credentials"

/**
 * Holds an account until the transaction ends, so that what adds a way into it
 * and what takes ways away happen one after the other. Lock the account first,
 * then its sessions, grants and machines.
 */
export async function lockAccount(accountId: string, tx: Database) {
  const [row] = await tx
    .select({ email: user.email, emailVerified: user.emailVerified })
    .from(user)
    .where(eq(user.id, accountId))
    .for("no key update")
  return row ?? null
}

/**
 * Deletes a locked account with all it holds: every other table refers to its
 * row. Its machines and browsers are signed out by that.
 */
export async function remove(accountId: string, tx: Transaction) {
  // Mailed links and browsers that skip the second step: Better Auth keeps the
  // account's id in each, without a reference.
  await tx.delete(verification).where(eq(verification.value, accountId))
  await tx.delete(user).where(eq(user.id, accountId))
  await tx
    .insert(deletedAccount)
    .values({ accountHash: hashCredential(accountId) })
}

export async function wasDeleted(accountId: string, tx: Transaction) {
  const rows = await tx
    .select({ id: deletedAccount.id })
    .from(deletedAccount)
    .where(eq(deletedAccount.accountHash, hashCredential(accountId)))
  return rows.length > 0
}
