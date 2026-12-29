import { afterAll, expect, test } from "vitest"
import { client } from "../db"
import { addMachine, newAccount } from "../testing"
import * as audit from "./audit"

afterAll(() => client.end())

test("an account sees its last security events, and nobody else's", async () => {
  const ada = await newAccount()
  await addMachine(ada.id, { name: "Ada's laptop" })
  // It is kept, and says nothing about who can get in.
  await audit.record(ada.id, "plan_changed")
  const bob = await newAccount()

  const events = await audit.recentSecurity(ada.id)
  expect(events.map(({ kind }) => kind)).toEqual(["machine_added", "signed_in"])
  expect(events[0]?.details).toEqual({ machine: "Ada's laptop" })
  expect(events[1]).toMatchObject({
    details: { method: "password" },
    ipAddress: ada.browser.address,
  })
  const others = await audit.recentSecurity(bob.id)
  expect(others.map(({ kind }) => kind)).toEqual(["signed_in"])

  for (let n = 0; n < 25; n++) await audit.record(ada.id, "passkey_added")
  const latest = await audit.recentSecurity(ada.id)
  expect(latest).toHaveLength(20)
  expect(new Set(latest.map(({ kind }) => kind))).toEqual(
    new Set(["passkey_added"])
  )
})
