import { and, eq, exists, ne, not, or, sql } from "drizzle-orm"
import { type Database, db } from "../db"
import { account, user } from "../db/schema"
import { remove } from "../services/accounts"
import { ensurePersonalBag } from "../services/bags"
import { settings } from "../settings"

type Setup = Pick<
  typeof settings,
  "production" | "smtp" | "turnstileSecretKey"
> &
  Partial<Pick<typeof settings, "selfHosted">>

/** Why nobody can sign up on this server, or `null` when they can. */
export function whySignUpIsClosed(setup: Setup, isDevServer: boolean) {
  if (setup.selfHosted) {
    // Turnstile is there for those who want it: few strangers find such a server.
    return setup.smtp || isDevServer
      ? null
      : "SMTP_HOST is not set: no mail is sent, and accounts are made with the account command"
  }
  // The password is set through a mailed link.
  if (!setup.smtp && !isDevServer) {
    return "SMTP_HOST is not set: no mail is sent and sign-up is closed"
  }
  if (setup.production && setup.smtp && !setup.turnstileSecretKey) {
    return "TURNSTILE_SECRET_KEY is not set: sign-up is closed"
  }
  return null
}

export const signUpClosed = whySignUpIsClosed(settings, import.meta.env.DEV)

/** Better Auth's name for a sign-in with a password. */
const PASSWORD = "credential"

/** The account command writes no such row until its link was used. */
const signedUp = exists(
  db
    .select({ id: account.id })
    .from(account)
    .where(and(eq(account.userId, user.id), eq(account.providerId, PASSWORD)))
)

/**
 * Whether a self-hosted server has its first account: one whose address is
 * confirmed, or one that the account command made. A sign-up that nobody has
 * confirmed may be a stranger's, and keeps nobody out.
 */
async function hasFirstAccount(database: Database) {
  const rows = await database
    .select({ id: user.id })
    .from(user)
    .where(or(user.emailVerified, not(signedUp)))
    .limit(1)
  return rows.length > 0
}

/** On a self-hosted server: sign-up is only for whoever comes first. */
export const isForFirstOnly =
  settings.selfHosted !== null && !settings.selfHosted.signUpOpen

/**
 * Whether somebody may sign up right now. A self-hosted server is open until it
 * has its first account, and then only when `SIGNUP` says so.
 */
export async function maySignUp() {
  if (signUpClosed) return false
  return !isForFirstOnly || !(await hasFirstAccount(db))
}

/** Any number: the sign-ups for the first account wait for each other on it. */
const FIRST_ACCOUNT_LOCK = 7_310_422

/**
 * Makes the account that waits for its mail, in the place of any other that
 * does, so there is one at most. `false` when the server has its first account.
 */
export async function makeFirstAccount(email: string) {
  if (signUpClosed) return false
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${FIRST_ACCOUNT_LOCK})`)
    // Held, so that none of them is confirmed from here on.
    const waiting = await tx
      .select({ id: user.id, email: user.email })
      .from(user)
      .where(and(ne(user.emailVerified, true), signedUp))
      .for("update")
    if (await hasFirstAccount(tx)) return false
    for (const other of waiting) {
      if (other.email !== email) await remove(other.id, tx)
    }
    if (waiting.some((each) => each.email === email)) return true
    const [made] = await tx
      .insert(user)
      .values({ email, name: "" })
      .returning({ id: user.id })
    if (!made) throw new Error("The account was not stored")
    // Without a password: the mailed link sets it.
    await tx
      .insert(account)
      .values({ userId: made.id, accountId: made.id, providerId: PASSWORD })
    await ensurePersonalBag(made.id, tx)
    return true
  })
}
