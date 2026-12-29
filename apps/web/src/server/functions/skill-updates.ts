import { UpdateSkillUpdatesRequest } from "@agentbag/contract"
import { createServerFn } from "@tanstack/react-start"
import { getRequestHeaders } from "@tanstack/react-start/server"
import { auth } from "../auth"
import { ServiceError } from "../services/errors"
import * as skillUpdates from "../services/skillUpdates"
import { hideFaults } from "./faults"

/** Runs it for the signed-in account. A refusal is an answer for the screen. */
async function forAccount<Answer extends object>(
  work: (accountId: string) => Promise<Answer>
) {
  const current = await auth.api.getSession({ headers: getRequestHeaders() })
  if (!current) return { status: "sign_in_required" as const }
  try {
    return { status: "ok" as const, ...(await work(current.user.id)) }
  } catch (error) {
    if (error instanceof ServiceError) return { status: error.code }
    throw error
  }
}

/** The stored setting, and whether the account's plan has the feature. */
export const skillUpdateSettings = createServerFn().handler(
  hideFaults(() =>
    forAccount(async (accountId) => ({
      settings: await skillUpdates.read(accountId),
      isOnPlan: await skillUpdates.isOnPlan(accountId),
    }))
  )
)

/**
 * Changes what is named. `forbidden_plan` for an account on Free, which may only
 * turn it off.
 */
export const setSkillUpdates = createServerFn({ method: "POST" })
  .validator(UpdateSkillUpdatesRequest)
  .handler(
    hideFaults(({ data }) =>
      forAccount(async (accountId) => ({
        settings: await skillUpdates.set(accountId, data),
      }))
    )
  )
