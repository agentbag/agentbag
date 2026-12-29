import type { PgBoss } from "pg-boss"

/** This server takes no payments, so there are none to stop. */
export type Stopped = "renewal" | "plan" | null

export async function stopPayments(
  _accountId: string
): Promise<{ complete: boolean; stopped: Stopped }> {
  return { complete: true, stopped: null }
}

export async function startBillingJobs(_boss: PgBoss) {}
