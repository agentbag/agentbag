import { and, eq } from "drizzle-orm"
import { Handle } from "@/lib/handles"
import { db } from "../db"
import { bag, profile } from "../db/schema"
import * as bags from "./bags"
import { contentsOf, type PublicContents, remembered } from "./publicBag"

export type { PublicContents }

export type PublicProfile = PublicContents & { handle: string }

/**
 * What the page at `/<handle>` shows. `null` when there is no such handle, and
 * when its owner shows no bag: a visitor cannot tell the two apart. The version
 * of the bag is part of the question, so a change is seen at once.
 */
export async function publicProfile(
  handle: string
): Promise<PublicProfile | null> {
  const [row] = await db
    .select({
      accountId: profile.accountId,
      bagId: bag.id,
      seq: bag.headSeq,
    })
    .from(profile)
    .innerJoin(
      bag,
      and(eq(bag.id, profile.publicBagId), eq(bag.accountId, profile.accountId))
    )
    .where(eq(profile.handle, handle))
  if (!row) return null
  const { accountId, bagId, seq } = row
  const contents = await remembered(handle, `${bagId} ${seq}`, () =>
    preview(accountId, bagId)
  )
  return { handle, ...contents }
}

/** What everybody sees of a bag, or would see if it were public. */
export async function preview(
  accountId: string,
  bagId: string
): Promise<PublicContents> {
  return contentsOf(accountId, await bags.headOf(accountId, bagId))
}

/** The account's own settings. Without a handle it has no public page. */
export async function get(accountId: string) {
  const [row] = await db
    .select({ handle: profile.handle, bagId: profile.publicBagId })
    .from(profile)
    .where(eq(profile.accountId, accountId))
  return { handle: row?.handle ?? null, bagId: row?.bagId ?? null }
}

export type SaveOutcome =
  | { status: "saved" }
  /** The handle is not allowed, or somebody has it. */
  | { status: "refused"; message: string }

/** `bagId` is the bag that everybody may see, or `null` for none. */
export async function save(
  accountId: string,
  { handle, bagId }: { handle: string; bagId: string | null }
): Promise<SaveOutcome> {
  const checked = Handle.safeParse(handle)
  if (!checked.success) {
    const message =
      checked.error.issues[0]?.message ?? "This name cannot be used."
    return { status: "refused", message }
  }
  const values = { handle: checked.data, publicBagId: bagId }
  try {
    await db
      .insert(profile)
      .values({ accountId, ...values })
      .onConflictDoUpdate({
        target: profile.accountId,
        set: { ...values, updatedAt: new Date() },
      })
  } catch (error) {
    // The database decides, so two accounts cannot take a name at once.
    if (isRefusal(error, UNIQUE)) {
      return { status: "refused", message: "This name is taken." }
    }
    // A bag of another account, or one that is gone.
    if (isRefusal(error, FOREIGN_KEY)) throw bags.noSuchBag()
    throw error
  }
  return { status: "saved" }
}

const UNIQUE = "23505"
const FOREIGN_KEY = "23503"

/** By the code alone: the built server has the error's class more than once. */
function isRefusal(error: unknown, code: string) {
  return error instanceof Error && "code" in error && error.code === code
}
