import { createServerFn } from "@tanstack/react-start"
import { getRequestHeaders } from "@tanstack/react-start/server"
import { z } from "zod"
import { auth } from "../auth"
import { approveFromBrowser } from "../auth/approve-device"
import * as deviceGrants from "../services/deviceGrants"
import { ServiceError } from "../services/errors"
import { hideFaults } from "./faults"

const UserCode = z.strictObject({ userCode: z.string().min(1).max(20) })

/** Too many wrong codes are an answer for the screen, not a fault. */
function orRateLimited(error: unknown) {
  if (error instanceof ServiceError && error.code === "rate_limited") {
    return "rate_limited" as const
  }
  throw error
}

async function signedInAccount() {
  const current = await auth.api.getSession({ headers: getRequestHeaders() })
  return current?.user.id ?? null
}

/** Lets the machine that shows this code into the signed-in account. */
export const approveDevice = createServerFn({ method: "POST" })
  .validator(UserCode)
  .handler(
    hideFaults(({ data }) =>
      approveFromBrowser(getRequestHeaders(), data.userCode)
    )
  )

/** The machine behind a code, for the person who decides about it. */
export const describeDevice = createServerFn()
  .validator(UserCode)
  .handler(
    hideFaults(async ({ data }) => {
      const accountId = await signedInAccount()
      if (!accountId) return { status: "sign_in_required" as const }
      const grant = await deviceGrants
        .describe(accountId, data.userCode)
        .catch(orRateLimited)
      if (grant === "rate_limited") return { status: grant }
      if (!grant) return { status: "unknown" as const }
      const { machineName, os, ipAddress, createdAt, expiresAt } = grant
      return {
        status: "waiting" as const,
        machine: { name: machineName, os, ipAddress, createdAt },
        // Time left, because the browser's clock may be wrong.
        expiresInMs: expiresAt.getTime() - Date.now(),
      }
    })
  )

export const denyDevice = createServerFn({ method: "POST" })
  .validator(UserCode)
  .handler(
    hideFaults(async ({ data }) => {
      const accountId = await signedInAccount()
      if (!accountId) return { status: "sign_in_required" as const }
      const denied = await deviceGrants
        .deny(accountId, data.userCode)
        .catch(orRateLimited)
      if (denied === "rate_limited") return { status: denied }
      return { status: denied ? ("denied" as const) : ("expired" as const) }
    })
  )
