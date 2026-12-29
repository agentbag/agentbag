import {
  DEFAULT_SKILL_UPDATE_RUNS,
  PLAN_LIMITS,
  SKILL_UPDATE_AGENTS,
  type SkillUpdateAgent,
  type UpdateSkillUpdatesRequest,
} from "@agentbag/contract"
import { eq } from "drizzle-orm"
import { type Database, db } from "../db"
import { skillUpdateSetting } from "../db/schema"
import { planFor } from "./entitlements"
import { ServiceError } from "./errors"

export type SkillUpdates = {
  enabled: boolean
  agents: SkillUpdateAgent[]
  /** How often a day one machine may start an agent. */
  dailyCap: number
}

const DEFAULT: SkillUpdates = {
  enabled: false,
  agents: [...SKILL_UPDATE_AGENTS],
  dailyCap: DEFAULT_SKILL_UPDATE_RUNS,
}

/** What is stored. It applies only while `isOnPlan`. */
export async function read(
  accountId: string,
  database: Database = db
): Promise<SkillUpdates> {
  const [row] = await database
    .select()
    .from(skillUpdateSetting)
    .where(eq(skillUpdateSetting.accountId, accountId))
  return row ? settingOf(row) : DEFAULT
}

/**
 * What is not named stays as it is. Without the plan it can still be turned off,
 * and nothing else.
 */
export async function set(
  accountId: string,
  changes: UpdateSkillUpdatesRequest
): Promise<SkillUpdates> {
  const isTurnedOff =
    changes.enabled === false &&
    changes.agents === undefined &&
    changes.dailyCap === undefined
  if (!isTurnedOff) await assertOnPlan(accountId)
  const [row] = await db
    .insert(skillUpdateSetting)
    .values({ accountId, ...DEFAULT, ...changes })
    // Without a change there is a time to store, so this is never empty.
    .onConflictDoUpdate({
      target: skillUpdateSetting.accountId,
      set: { ...changes, updatedAt: new Date() },
    })
    .returning()
  if (!row) throw new Error("The setting was not stored")
  return settingOf(row)
}

export async function isOnPlan(accountId: string, database: Database = db) {
  return PLAN_LIMITS[await planFor(accountId, database)].skillUpdates
}

/** Refuses a version by an agent that the user has not allowed, or no more. */
export async function assertOn(accountId: string, database?: Database) {
  await assertOnPlan(accountId, database)
  if (!(await read(accountId, database)).enabled)
    throw new ServiceError("validation", "Skill updates are turned off")
}

async function assertOnPlan(accountId: string, database?: Database) {
  if (!(await isOnPlan(accountId, database)))
    throw new ServiceError("forbidden_plan", "Skill updates are part of Pro")
}

function settingOf(row: typeof skillUpdateSetting.$inferSelect): SkillUpdates {
  const { enabled, dailyCap } = row
  const agents = SKILL_UPDATE_AGENTS.filter((agent) =>
    row.agents.includes(agent)
  )
  return { enabled, agents, dailyCap }
}
