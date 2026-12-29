import { randomUUID } from "node:crypto"
import { ApiError, DeviceCodeResponse } from "@agentbag/contract"
import { and, eq } from "drizzle-orm"
import { afterAll, expect, test, vi } from "vitest"
import { approveFromBrowser } from "../../auth/approve-device"
import { client, db } from "../../db"
import { deviceGrant, machine } from "../../db/schema"
import * as audit from "../../services/audit"
import * as deviceGrants from "../../services/deviceGrants"
import * as machines from "../../services/machines"
import { addMachine, call, newAccount, newAddress } from "../../testing"

afterAll(() => client.end())

const body = () => ({
  installationId: randomUUID(),
  machine: { name: "laptop", os: "linux", agents: [], cliVersion: "1.0.0" },
})

const details = (installationId: string = randomUUID()) => ({
  installationId,
  name: "laptop",
  os: "linux",
  agents: [],
  cliVersion: "1.0.0",
})

async function codeOf(response: Response) {
  return ApiError.parse(await response.json()).error.code
}

test("one address starts ten sign-ins in ten minutes", async () => {
  const address = newAddress()
  const start = (from: string | null) =>
    call("POST", "/device/code", { body: body(), address: from })
  // At once, so that a count read before it is written would let more in.
  const answers = await Promise.all(
    Array.from({ length: 25 }, () => start(address))
  )
  expect(answers.filter(({ status }) => status === 200)).toHaveLength(10)

  const refused = await start(address)
  expect(refused.status).toBe(429)
  expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0)
  expect(await codeOf(refused)).toBe("rate_limited")
  expect((await start(newAddress())).status).toBe(200)
})

test("the addresses of one IPv6 network share a limit", async () => {
  const network = Array.from({ length: 3 }, () => randomUUID().slice(0, 4))
  const statuses: number[] = []
  for (let i = 1; i <= 11; i++) {
    const address = `2001:${network.join(":")}::${i}`
    const answer = await call("POST", "/device/code", { body: body(), address })
    statuses.push(answer.status)
  }
  expect(statuses).toEqual([...Array(10).fill(200), 429])
})

test("requests without Cloudflare's address share one limit", async () => {
  const answers = await Promise.all(
    Array.from({ length: 11 }, () =>
      call("POST", "/device/code", { body: body(), address: null })
    )
  )
  expect(answers.some(({ status }) => status === 429)).toBe(true)
})

test("one address polls sixty times a minute", async () => {
  const address = newAddress()
  const poll = () =>
    call("POST", "/device/token", { body: { deviceCode: "unknown" }, address })
  const answers = await Promise.all(Array.from({ length: 70 }, poll))
  expect(answers.filter(({ status }) => status === 400)).toHaveLength(60)
  expect(answers.filter(({ status }) => status === 429)).toHaveLength(10)
})

test("an address holds a limited number of open sign-ins", async () => {
  const address = newAddress()
  for (let i = 0; i < 20; i++) await deviceGrants.start(details(), address)
  await expect(deviceGrants.start(details(), address)).rejects.toMatchObject({
    code: "rate_limited",
  })
  // Those that are over make room.
  await db
    .update(deviceGrant)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(deviceGrant.ipAddress, address))
  await deviceGrants.start(details(), address)
  expect(
    await db
      .select()
      .from(deviceGrant)
      .where(eq(deviceGrant.ipAddress, address))
  ).toHaveLength(1)
})

test("sign-ins that ended an hour ago are deleted", async () => {
  const [old, recent] = [newAddress(), newAddress()]
  for (const [address, minutes] of [
    [old, 61],
    [recent, 59],
  ] as const) {
    await deviceGrants.start(details(), address)
    await db
      .update(deviceGrant)
      .set({ expiresAt: new Date(Date.now() - minutes * 60_000) })
      .where(eq(deviceGrant.ipAddress, address))
  }
  await deviceGrants.start(details(), newAddress())
  const left = (address: string) =>
    db.select().from(deviceGrant).where(eq(deviceGrant.ipAddress, address))
  expect(await left(old)).toHaveLength(0)
  expect(await left(recent)).toHaveLength(1)
})

test("an account may try ten wrong codes, then not even the right one", async () => {
  const { id, browser } = await newAccount()
  const { userCode } = await deviceGrants.start(details(), newAddress())
  // Right codes do not count.
  for (let i = 0; i < 12; i++) {
    expect(await deviceGrants.describe(id, userCode)).not.toBeNull()
  }

  const guesses = await Promise.allSettled(
    Array.from({ length: 30 }, (_, i) => {
      const act = [
        deviceGrants.describe,
        deviceGrants.approve,
        deviceGrants.deny,
      ][i % 3]
      return act?.(id, "BBBB-BBBB")
    })
  )
  const tried = guesses.filter(({ status }) => status === "fulfilled")
  expect(tried).toHaveLength(10)

  for (const act of [
    deviceGrants.describe,
    deviceGrants.approve,
    deviceGrants.deny,
  ]) {
    await expect(act(id, userCode)).rejects.toMatchObject({
      code: "rate_limited",
    })
  }
  expect(await approveFromBrowser(browser.headers, userCode)).toEqual({
    status: "rate_limited",
  })
  // Somebody else is not affected.
  const other = await newAccount()
  expect(await deviceGrants.describe(other.id, userCode)).not.toBeNull()
})

test("every credential is written down, also for a known machine", async () => {
  const { id } = await newAccount()
  const installationId = randomUUID()
  await addMachine(id, { installationId })
  await addMachine(id, { installationId })

  const added = (await audit.list(id)).filter((e) => e.kind === "machine_added")
  expect(added).toHaveLength(2)
})

test("a machine removed while a new code waits does not come back", async () => {
  const { id } = await newAccount()
  const installationId = randomUUID()
  const { machineId } = await addMachine(id, { installationId })
  const other = await deviceGrants.start(details(), newAddress())
  await deviceGrants.approve(id, other.userCode)
  const grant = await deviceGrants.start(details(installationId), newAddress())
  await deviceGrants.approve(id, grant.userCode)

  expect(await machines.remove(id, machineId)).toBe(true)

  const response = await call("POST", "/device/token", {
    body: { deviceCode: grant.deviceCode },
  })
  expect(response.status).toBe(400)
  expect(await codeOf(response)).toBe("expired_token")
  expect(await machines.list(id)).toEqual([])
  // The grant of another machine is not touched.
  expect((await deviceGrants.poll(other.deviceCode)).account.id).toBe(id)
})

test("removing a machine and redeeming its code at once leaves no credential", async () => {
  const { id } = await newAccount()
  for (let i = 0; i < 8; i++) {
    const installationId = randomUUID()
    const { machineId } = await addMachine(id, { installationId })
    const grant = await deviceGrants.start(
      details(installationId),
      newAddress()
    )
    await deviceGrants.approve(id, grant.userCode)
    const [polled, removed] = await Promise.allSettled([
      deviceGrants.poll(grant.deviceCode),
      machines.remove(id, machineId),
    ])
    expect(removed).toMatchObject({ status: "fulfilled", value: true })
    if (polled.status === "rejected") {
      expect(polled.reason).toMatchObject({ code: "expired_token" })
    } else {
      const me = await call("GET", "/me", { token: polled.value.token })
      expect(me.status).toBe(401)
    }
    expect(await machines.list(id)).toEqual([])
  }
})

test("a push cannot commit for a machine that was removed or is read-only", async () => {
  const { id } = await newAccount()
  const other = await newAccount()
  const { machineId } = await addMachine(id)
  const check = (accountId: string) =>
    db.transaction((tx) => machines.assertWritable(tx, accountId, machineId))
  await check(id)
  await expect(check(other.id)).rejects.toMatchObject({ code: "unauthorized" })

  // The removal waits until the push is over, so the two never overlap.
  const order: string[] = []
  let removing: Promise<unknown> | undefined
  await db.transaction(async (tx) => {
    await machines.assertWritable(tx, id, machineId)
    removing = machines.remove(id, machineId).then(() => order.push("removed"))
    await new Promise((resolve) => setTimeout(resolve, 200))
    order.push("pushed")
  })
  await removing
  expect(order).toEqual(["pushed", "removed"])
  await expect(check(id)).rejects.toMatchObject({ code: "unauthorized" })

  // Over the Free plan's limit of two, the least recently used is read-only.
  const second = await addMachine(id)
  await addMachine(id)
  await db.insert(machine).values({
    accountId: id,
    bagId: second.bagId,
    installationId: randomUUID(),
    tokenHash: randomUUID(),
    name: "third",
    os: "linux",
    agents: [],
    cliVersion: "1.0.0",
  })
  await expect(
    db.transaction((tx) => machines.assertWritable(tx, id, second.machineId))
  ).rejects.toMatchObject({ code: "forbidden_plan" })

  await machines.signOut(id, second.machineId)
  await expect(
    db.transaction((tx) => machines.assertWritable(tx, id, second.machineId))
  ).rejects.toMatchObject({ code: "unauthorized" })
})

test("a fault answers internal, without detail", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  const real = client.unsafe.bind(client)
  const broken = vi
    .spyOn(client, "unsafe")
    .mockImplementation(((query: string, ...rest: [never, never]) =>
      real(
        query.replace('"machine"', '"missing"'),
        ...rest
      )) as typeof client.unsafe)
  const response = await call("GET", "/me", { token: "secret-credential" })
  broken.mockRestore()

  expect(response.status).toBe(500)
  expect(await response.json()).toEqual({
    error: { code: "internal", message: "Something went wrong on our side" },
  })
  expect(log).toHaveBeenCalled()
  log.mockRestore()
})

test("a redeemed grant is stored as redeemed", async () => {
  const { id } = await newAccount()
  const started = await call("POST", "/device/code", { body: body() })
  const { userCode, deviceCode } = DeviceCodeResponse.parse(
    await started.json()
  )
  await deviceGrants.approve(id, userCode)
  await deviceGrants.poll(deviceCode)
  const rows = await db
    .select()
    .from(deviceGrant)
    .where(
      and(eq(deviceGrant.userCode, userCode), eq(deviceGrant.state, "redeemed"))
    )
  expect(rows).toHaveLength(1)
})
