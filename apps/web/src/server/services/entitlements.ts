import {
  DEFAULT_LIMITS,
  type Limits,
  PLAN_LIMITS,
  PLANS,
  type Plan,
} from "@agentbag/contract"
import { and, asc, desc, eq, inArray, isNotNull } from "drizzle-orm"
import { type Database, db } from "../db"
import { bag, machine, membership } from "../db/schema"
import { settings } from "../settings"

/** `past_due` is the time in which Whop tries the card again. */
export const PRO_STATUSES = ["active", "trialing", "past_due"]

export function isProStatus(status: string) {
  return PRO_STATUSES.includes(status)
}

/** The highest of these plans. */
export function highest(plans: Plan[]): Plan {
  const highestFirst = [...PLANS].reverse()
  return highestFirst.find((plan) => plans.includes(plan)) ?? "free"
}

/** The highest plan that the account has a membership for. */
export async function planFor(
  accountId: string,
  database: Database = db
): Promise<Plan> {
  // There are no plans on somebody's own server: everybody has all of it.
  if (settings.selfHosted) return "pro"
  const rows = await database
    .selectDistinct({ plan: membership.plan })
    .from(membership)
    .where(
      and(
        eq(membership.accountId, accountId),
        inArray(membership.status, PRO_STATUSES)
      )
    )
  return highest(rows.map(({ plan }) => plan))
}

export type AccountLimits = Limits & {
  bags: number | null
  machines: number | null
  historyDays: number
}

export function limitsOf(plan: Plan): AccountLimits {
  const { bags, machines, historyDays, ...limits } = PLAN_LIMITS[plan]
  const maxAccountBytes =
    settings.selfHosted?.accountBytes ?? limits.maxAccountBytes
  return { ...DEFAULT_LIMITS, maxAccountBytes, bags, machines, historyDays }
}

export async function limitsFor(accountId: string, database: Database = db) {
  return limitsOf(await planFor(accountId, database))
}

/** Versions made before this moment are neither shown nor given back. */
export async function historyStart(accountId: string, database: Database = db) {
  const { historyDays } = await limitsFor(accountId, database)
  return new Date(Date.now() - historyDays * 24 * 60 * 60 * 1000)
}

/** The bags over the plan's limit: every one but the oldest. */
export async function readOnlyBags(
  accountId: string,
  database: Database = db
): Promise<Set<string>> {
  const { bags: limit } = await limitsFor(accountId, database)
  if (limit === null) return new Set()
  const rows = await database
    .select({ id: bag.id })
    .from(bag)
    .where(eq(bag.accountId, accountId))
    .orderBy(asc(bag.createdAt), asc(bag.id))
    .offset(limit)
  return new Set(rows.map((row) => row.id))
}

/**
 * The machines over the plan's limit: every signed-in one but those used most
 * recently.
 */
export async function readOnlyMachines(
  accountId: string,
  database: Database = db
): Promise<Set<string>> {
  const { machines: limit } = await limitsFor(accountId, database)
  if (limit === null) return new Set()
  const rows = await database
    .select({ id: machine.id })
    .from(machine)
    .where(and(eq(machine.accountId, accountId), isNotNull(machine.tokenHash)))
    .orderBy(desc(machine.activeAt), desc(machine.id))
    .offset(limit)
  return new Set(rows.map((row) => row.id))
}
