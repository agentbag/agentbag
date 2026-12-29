import { and, desc, eq, inArray, sql } from "drizzle-orm"
import { type Database, db } from "../db"
import { type AuditKind, auditEvent } from "../db/schema"

export async function record(
  accountId: string,
  kind: AuditKind,
  about: { details?: Record<string, string>; ipAddress?: string | null } = {},
  database: Database = db
) {
  const { details = {}, ipAddress = null } = about
  // The time now: a column's default is the time the transaction began.
  const createdAt = sql`clock_timestamp()`
  await database
    .insert(auditEvent)
    .values({ accountId, kind, details, ipAddress, createdAt })
}

const shown = {
  id: auditEvent.id,
  kind: auditEvent.kind,
  details: auditEvent.details,
  ipAddress: auditEvent.ipAddress,
  createdAt: auditEvent.createdAt,
}

/** Newest first. */
export function list(accountId: string, limit = 50) {
  return db
    .select(shown)
    .from(auditEvent)
    .where(eq(auditEvent.accountId, accountId))
    .orderBy(desc(auditEvent.id))
    .limit(limit)
}

/** The events about who can get into an account. */
const SECURITY_KINDS = [
  "signed_in",
  "passkey_added",
  "passkey_removed",
  "password_changed",
  "two_factor_enabled",
  "two_factor_disabled",
  "backup_codes_replaced",
  "machine_added",
  "machine_removed",
] as const satisfies AuditKind[]
export type SecurityKind = (typeof SECURITY_KINDS)[number]

const MOST_SHOWN = 20

/** The last events about who can get into an account, newest first. */
export async function recentSecurity(accountId: string) {
  const rows = await db
    .select(shown)
    .from(auditEvent)
    .where(
      and(
        eq(auditEvent.accountId, accountId),
        inArray(auditEvent.kind, SECURITY_KINDS)
      )
    )
    .orderBy(desc(auditEvent.id))
    .limit(MOST_SHOWN)
  return rows as ((typeof rows)[number] & { kind: SecurityKind })[]
}
