import { parseArgs } from "node:util"
import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/postgres-js"
import postgres from "postgres"
import { z } from "zod"
import type { Database } from "../db/index.ts"
import { bag, user, verification } from "../db/schema/index.ts"
import { newCredential } from "../services/credentials.ts"

/**
 * Makes an account, or a new password for one, on a server that sends no mail:
 * the link that a mail would carry is printed instead. Whoever has the link
 * chooses the password, and it works once.
 */

const USAGE = `Usage: account add <email>     make an account and print its link
       account reset <email>   print a link to choose a new password`

const LINK_HOURS = 24

const Email = z.email().max(320).toLowerCase()

/** What the person who typed the command can put right. */
export class CommandError extends Error {}

export async function accountLink(
  action: string | undefined,
  typed: string | undefined,
  { database, origin }: { database: Database; origin: string }
) {
  if ((action !== "add" && action !== "reset") || !typed) {
    throw new CommandError(USAGE)
  }
  const { data: email } = Email.safeParse(typed.trim())
  if (!email) throw new CommandError(`"${typed}" is not an email address`)

  return database.transaction(async (tx) => {
    const find = async () => {
      const [row] = await tx
        .select({ id: user.id, isVerified: user.emailVerified })
        .from(user)
        .where(eq(user.email, email))
      return row
    }
    let owner = await find()
    if (action === "reset" && !owner) {
      throw new CommandError(`There is no account ${email}`)
    }
    if (action === "add" && owner?.isVerified) {
      throw new CommandError(`${email} has an account. Use: account reset`)
    }
    if (!owner) {
      await tx.insert(user).values({ email, name: "" })
      owner = await find()
      if (!owner) throw new Error("The account was not stored")
      // The same bag that a sign-up makes: see `ensurePersonalBag`.
      await tx
        .insert(bag)
        .values({ accountId: owner.id, name: "Personal", slug: "personal" })
    }
    const token = newCredential()
    // The form in which Better Auth's own reset looks it up.
    await tx.insert(verification).values({
      identifier: `reset-password:${token}`,
      value: owner.id,
      expiresAt: new Date(Date.now() + LINK_HOURS * 60 * 60 * 1000),
    })
    const page = owner.isVerified ? "/reset-password" : "/set-password"
    return `${new URL(page, origin)}?token=${token}`
  })
}

if (import.meta.main) {
  const { DATABASE_URL: databaseUrl, BETTER_AUTH_URL: origin } = process.env
  if (!databaseUrl) throw new Error("DATABASE_URL is not set")
  if (!origin) throw new Error("BETTER_AUTH_URL is not set")
  const { positionals } = parseArgs({ allowPositionals: true })
  const [action, email, ...rest] = positionals
  const client = postgres(databaseUrl, { max: 1, onnotice: () => {} })
  try {
    const database = drizzle({ client })
    const wanted = rest.length > 0 ? undefined : action
    const link = await accountLink(wanted, email, { database, origin })
    console.log(`Open this link to choose the password. It works once, for ${LINK_HOURS} hours:

${link}`)
  } catch (error) {
    if (!(error instanceof CommandError)) throw error
    console.error(error.message)
    process.exitCode = 1
  } finally {
    await client.end()
  }
}
