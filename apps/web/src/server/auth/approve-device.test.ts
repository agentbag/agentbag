import { randomUUID } from "node:crypto"
import { eq } from "drizzle-orm"
import { afterAll, expect, test } from "vitest"
import { client, db } from "../db"
import { session } from "../db/schema"
import * as deviceGrants from "../services/deviceGrants"
import { newAccount, newAddress } from "../testing"
import { approveFromBrowser } from "./approve-device"

afterAll(() => client.end())

function startGrant() {
  return deviceGrants.start(
    {
      installationId: randomUUID(),
      name: "laptop",
      os: "linux",
      agents: [],
      cliVersion: "1.0.0",
    },
    newAddress()
  )
}

test("only a recent sign-in can approve a machine", async () => {
  const { id, browser } = await newAccount()
  const { userCode, deviceCode } = await startGrant()
  const approve = () => approveFromBrowser(browser.headers, userCode)

  expect(await approveFromBrowser(new Headers(), userCode)).toEqual({
    status: "sign_in_required",
  })

  const old = new Date(Date.now() - 2 * 60 * 60 * 1000)
  await db.update(session).set({ createdAt: old }).where(eq(session.userId, id))
  expect(await approve()).toEqual({ status: "sign_in_required" })
  expect(await deviceGrants.describe(id, userCode)).not.toBeNull()

  await db
    .update(session)
    .set({ createdAt: new Date() })
    .where(eq(session.userId, id))
  expect(await approve()).toEqual({ status: "approved" })
  expect(await approve()).toEqual({ status: "expired" })
  expect((await deviceGrants.poll(deviceCode)).account.id).toBe(id)
})
