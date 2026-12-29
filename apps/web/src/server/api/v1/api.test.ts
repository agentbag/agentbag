import { randomUUID } from "node:crypto"
import {
  ApiError,
  BAG_PARTS,
  DeviceCodeResponse,
  DeviceTokenResponse,
  MeResponse,
  UpdateMachineResponse,
} from "@agentbag/contract"
import { eq } from "drizzle-orm"
import { afterAll, expect, test } from "vitest"
import { auth } from "../../auth"
import { client, db } from "../../db"
import {
  bag,
  bagVersion,
  deviceGrant,
  machine,
  membership,
  user,
} from "../../db/schema"
import * as audit from "../../services/audit"
import * as deviceGrants from "../../services/deviceGrants"
import { readOnlyBags } from "../../services/entitlements"
import * as machines from "../../services/machines"
import { Browser, call, goPro, newAccount, newAddress } from "../../testing"

afterAll(() => client.end())

function codeRequest(installationId: string = randomUUID(), name = "laptop") {
  const agents = ["claude", "codex"]
  return {
    installationId,
    machine: { name, os: "linux", agents, cliVersion: "1.0.0" },
  }
}

async function startGrant(
  installationId?: string,
  name?: string,
  address?: string
) {
  const body = codeRequest(installationId, name)
  const response = await call("POST", "/device/code", { body, address })
  expect(response.status).toBe(200)
  return DeviceCodeResponse.parse(await response.json())
}

function poll(deviceCode: string) {
  return call("POST", "/device/token", { body: { deviceCode } })
}

async function errorOf(response: Response) {
  return ApiError.parse(await response.json()).error
}

/** Lets the tool poll again without the five seconds between two polls. */
async function forgetPoll(userCode: string) {
  await db
    .update(deviceGrant)
    .set({ lastPolledAt: null })
    .where(eq(deviceGrant.userCode, userCode))
}

async function addMachine(accountId: string, name?: string, id?: string) {
  const grant = await startGrant(id, name)
  expect(await deviceGrants.approve(accountId, grant.userCode)).toBe(true)
  return poll(grant.deviceCode)
}

async function signIn(accountId: string, name?: string, id?: string) {
  const response = await addMachine(accountId, name, id)
  expect(response.status).toBe(200)
  return DeviceTokenResponse.parse(await response.json())
}

test("the device flow goes from a code to a working credential", async () => {
  const { id, email } = await newAccount()
  const address = newAddress()
  const grant = await startGrant(undefined, undefined, address)

  expect(grant).toMatchObject({
    verificationUri: "https://agentbag.test/device",
    verificationUriComplete: `https://agentbag.test/device?code=${grant.userCode}`,
    expiresIn: 600,
    interval: 5,
  })
  expect(grant.userCode).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[^-AEIOUY]{4}$/)

  const waiting = await poll(grant.deviceCode)
  expect(waiting.status).toBe(400)
  expect((await errorOf(waiting)).code).toBe("authorization_pending")

  expect(await deviceGrants.describe(id, grant.userCode)).toMatchObject({
    machineName: "laptop",
    os: "linux",
    ipAddress: address,
  })
  const typed = grant.userCode.toLowerCase().replace("-", " ")
  expect(await deviceGrants.approve(id, typed)).toBe(true)
  await forgetPoll(grant.userCode)

  const redeemed = await poll(grant.deviceCode)
  expect(redeemed.status).toBe(200)
  const signedIn = DeviceTokenResponse.parse(await redeemed.json())
  expect(signedIn.account).toEqual({ id, email })
  expect(Buffer.from(signedIn.token, "base64url")).toHaveLength(32)

  const me = await call("GET", "/me", { token: signedIn.token })
  expect(MeResponse.parse(await me.json())).toEqual({
    account: { id, email },
    plan: "free",
    limits: {
      maxFileBytes: 524_288,
      maxBagFiles: 2_000,
      maxBagBytes: 26_214_400,
      maxAccountBytes: 104_857_600,
      bags: 1,
      machines: 2,
      historyDays: 30,
    },
    machine: {
      id: signedIn.machineId,
      name: "laptop",
      bagId: signedIn.bagId,
      readOnly: false,
      agentsOff: [],
      partsOff: ["memory", "plugins"],
      parts: [...BAG_PARTS],
    },
    skillUpdates: {
      enabled: false,
      agents: ["claude", "codex", "copilot"],
      dailyCap: 3,
    },
  })
  expect((await audit.list(id))[0]).toMatchObject({
    kind: "machine_added",
    details: { machine: "laptop" },
  })
})

test("codes and credentials are stored only as hashes", async () => {
  const { id } = await newAccount()
  const grant = await startGrant()
  await deviceGrants.approve(id, grant.userCode)
  const { token } = await (await poll(grant.deviceCode)).json()

  const [grants, rows] = await Promise.all([
    db
      .select()
      .from(deviceGrant)
      .where(eq(deviceGrant.userCode, grant.userCode)),
    db.select().from(machine).where(eq(machine.accountId, id)),
  ])

  expect(rows).toHaveLength(1)
  const stored = JSON.stringify([grants, rows])
  expect(stored).not.toContain(grant.deviceCode)
  expect(stored).not.toContain(token)
})

test("a code gives a credential only once", async () => {
  const { id } = await newAccount()
  const grant = await startGrant()
  await deviceGrants.approve(id, grant.userCode)

  const answers = await Promise.all([
    poll(grant.deviceCode),
    poll(grant.deviceCode),
  ])

  expect(answers.map(({ status }) => status).sort()).toEqual([200, 400])
  const again = await poll(grant.deviceCode)
  expect((await errorOf(again)).code).toBe("expired_token")
  expect(await machines.list(id)).toHaveLength(1)
})

test("a refused sign-in answers access_denied", async () => {
  const { id } = await newAccount()
  const grant = await startGrant()

  expect(await deviceGrants.deny(id, grant.userCode)).toBe(true)

  expect(await deviceGrants.approve(id, grant.userCode)).toBe(false)
  const response = await poll(grant.deviceCode)
  expect(response.status).toBe(400)
  expect((await errorOf(response)).code).toBe("access_denied")
})

test("an expired code can be neither approved nor redeemed", async () => {
  const { id } = await newAccount()
  const [late, approved] = [await startGrant(), await startGrant()]
  await deviceGrants.approve(id, approved.userCode)
  for (const { userCode } of [late, approved]) {
    await db
      .update(deviceGrant)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(deviceGrant.userCode, userCode))
  }

  expect(await deviceGrants.describe(id, late.userCode)).toBeNull()
  expect(await deviceGrants.approve(id, late.userCode)).toBe(false)
  for (const { deviceCode } of [late, approved]) {
    const response = await poll(deviceCode)
    expect(response.status).toBe(400)
    expect((await errorOf(response)).code).toBe("expired_token")
  }
  expect((await errorOf(await poll("unknown"))).code).toBe("expired_token")
})

test("polling too fast answers slow_down with a longer interval", async () => {
  const grant = await startGrant()

  await poll(grant.deviceCode)
  const fast = await errorOf(await poll(grant.deviceCode))
  expect(fast).toMatchObject({ code: "slow_down", details: { interval: 10 } })

  await db
    .update(deviceGrant)
    .set({ lastPolledAt: new Date(Date.now() - 6_000) })
    .where(eq(deviceGrant.userCode, grant.userCode))
  const stillFast = await errorOf(await poll(grant.deviceCode))
  expect(stillFast.code).toBe("slow_down")

  await db
    .update(deviceGrant)
    .set({ lastPolledAt: new Date(Date.now() - 15_000) })
    .where(eq(deviceGrant.userCode, grant.userCode))
  const patient = await errorOf(await poll(grant.deviceCode))
  expect(patient.code).toBe("authorization_pending")
})

test("the same installation gets its machine back with a new credential", async () => {
  const { id } = await newAccount()
  const installationId = randomUUID()

  const first = await signIn(id, "laptop", installationId)
  const second = await signIn(id, "renamed", installationId)

  expect(second.machineId).toBe(first.machineId)
  expect(second.token).not.toBe(first.token)
  expect(await machines.list(id)).toMatchObject([{ name: "renamed" }])
  expect((await call("GET", "/me", { token: first.token })).status).toBe(401)
  expect((await call("GET", "/me", { token: second.token })).status).toBe(200)
})

test("a third machine is refused on Free and welcome on Pro", async () => {
  const { id } = await newAccount()
  const installationId = randomUUID()
  await signIn(id, "one", installationId)
  await signIn(id, "two")

  const third = await addMachine(id, "three")
  expect(third.status).toBe(403)
  expect((await errorOf(third)).code).toBe("forbidden_plan")
  expect(await machines.list(id)).toHaveLength(2)

  // A machine that already has its place can always sign in again.
  await signIn(id, "one", installationId)

  await goPro(id)
  await signIn(id, "three")
})

test("machines that sign in at once do not share the last place", async () => {
  const { id } = await newAccount()
  await signIn(id)
  const grants = await Promise.all(
    Array.from({ length: 6 }, () => startGrant())
  )
  for (const { userCode } of grants) await deviceGrants.approve(id, userCode)

  const answers = await Promise.all(
    grants.map(({ deviceCode }) => poll(deviceCode))
  )

  const refused = answers.filter(({ status }) => status === 403)
  expect(refused).toHaveLength(5)
  expect(await machines.list(id)).toHaveLength(2)
})

test("back on Free, the machines used least recently become read-only", async () => {
  const { id } = await newAccount()
  await goPro(id)
  const oldest = await signIn(id, "oldest")
  await signIn(id, "middle")
  await signIn(id, "newest")
  const readOnly = async () =>
    (await machines.list(id)).filter((m) => m.readOnly).map((m) => m.name)
  expect(await readOnly()).toEqual([])

  await db
    .update(membership)
    .set({ status: "expired" })
    .where(eq(membership.accountId, id))
  expect(await readOnly()).toEqual(["oldest"])

  // Syncing does not win it a place back.
  const patched = await call("PATCH", "/machine", {
    token: oldest.token,
    body: {},
  })
  expect(await patched.json()).toMatchObject({ readOnly: true })
  expect(await readOnly()).toEqual(["oldest"])

  await db
    .update(membership)
    .set({ status: "past_due" })
    .where(eq(membership.accountId, id))
  expect(await readOnly()).toEqual([])
})

test("on Free every bag but the oldest is read-only", async () => {
  const { id } = await newAccount()
  const [second] = await db
    .insert(bag)
    .values({ accountId: id, name: "work", slug: "work" })
    .returning({ id: bag.id })

  expect([...(await readOnlyBags(id))]).toEqual([second?.id])
  await goPro(id, "trialing")
  expect([...(await readOnlyBags(id))]).toEqual([])
})

test("a removed machine is signed out at once and leaves its history", async () => {
  const { id } = await newAccount()
  const { token, machineId, bagId } = await signIn(id)
  await db.insert(bagVersion).values({
    accountId: id,
    bagId,
    machineId,
    seq: 1,
    kind: "sync",
    tag: "tag",
    manifest: {},
    packs: [],
    conflicts: [],
  })

  expect(await machines.remove(id, machineId)).toBe(true)

  const response = await call("GET", "/me", { token })
  expect(response.status).toBe(401)
  expect(response.headers.get("www-authenticate")).toBe("Bearer")
  expect((await errorOf(response)).code).toBe("unauthorized")
  const versions = await db
    .select()
    .from(bagVersion)
    .where(eq(bagVersion.bagId, bagId))
  expect(versions).toMatchObject([{ seq: 1, machineId: null }])
  expect((await audit.list(id))[0]?.kind).toBe("machine_removed")
})

test("logging out ends the credential and frees the machine's place", async () => {
  const { id } = await newAccount()
  const installationId = randomUUID()
  const first = await signIn(id, "one", installationId)
  await signIn(id, "two")

  const response = await call("POST", "/logout", { token: first.token })
  expect(response.status).toBe(204)
  expect((await call("GET", "/me", { token: first.token })).status).toBe(401)
  await signIn(id, "three")

  expect((await addMachine(id, "one", installationId)).status).toBe(403)
})

test("a machine updates what it says about itself", async () => {
  const { id } = await newAccount()
  const { token, machineId, bagId } = await signIn(id)

  const body = { name: "desk", agents: ["copilot"], cliVersion: "1.1.0" }
  const response = await call("PATCH", "/machine", { token, body })

  expect(UpdateMachineResponse.parse(await response.json())).toEqual({
    id: machineId,
    name: "desk",
    bagId,
    readOnly: false,
    agentsOff: [],
    partsOff: ["memory", "plugins"],
    parts: [...BAG_PARTS],
  })
  const [stored] = await machines.list(id)
  expect(stored).toMatchObject(body)
  expect(stored?.lastSyncAt).toBeInstanceOf(Date)
})

test("a machine follows only a bag of its own account", async () => {
  const [ada, bob] = [await newAccount(), await newAccount()]
  const { token, bagId } = await signIn(ada.id)
  const other = await signIn(bob.id)
  const [work] = await db
    .insert(bag)
    .values({ accountId: ada.id, name: "work", slug: "work" })
    .returning({ id: bag.id })

  const stolen = await call("PATCH", "/machine", {
    token,
    body: { bagId: other.bagId },
  })
  expect(stolen.status).toBe(404)
  expect((await errorOf(stolen)).code).toBe("not_found")
  expect((await machines.list(ada.id))[0]?.bagId).toBe(bagId)

  const own = await call("PATCH", "/machine", {
    token,
    body: { bagId: work?.id },
  })
  expect(await own.json()).toMatchObject({ bagId: work?.id })
})

test("an account sees and removes only its own machines", async () => {
  const [ada, bob] = [await newAccount(), await newAccount()]
  const { machineId, token } = await signIn(bob.id)

  expect(await machines.list(ada.id)).toEqual([])
  expect(await machines.remove(ada.id, machineId)).toBe(false)

  expect(await machines.list(bob.id)).toHaveLength(1)
  expect((await call("GET", "/me", { token })).status).toBe(200)
})

test("a machine's credential is refused by every /api/auth route", async () => {
  const { id } = await newAccount()
  const { token } = await signIn(id)
  const endpoints = Object.values(auth.api).flatMap((endpoint) =>
    "path" in endpoint && endpoint.path ? [endpoint] : []
  )
  expect(endpoints.length).toBeGreaterThan(30)

  for (const { path, options } of endpoints) {
    const body = [options.method].flat().includes("GET") ? undefined : {}
    const response = await new Browser().request(path, body, {
      authorization: `Bearer ${token}`,
    })
    expect(response.status, path).toBe(401)
  }

  // Nor does Better Auth itself take it for a session.
  const headers = new Headers({ authorization: `Bearer ${token}` })
  expect(await auth.api.getSession({ headers })).toBeNull()
})

test("a website session does not open the API", async () => {
  const { browser } = await newAccount()
  const cookies = browser.headers.get("cookie") ?? ""
  const sessionToken = /session_token=([^.;]+)/.exec(cookies)?.[1]
  expect(sessionToken).toBeTruthy()

  for (const token of [undefined, sessionToken, "", "x y"]) {
    const response = await call("GET", "/me", { token })
    expect(response.status).toBe(401)
    expect((await errorOf(response)).code).toBe("unauthorized")
  }
})

test("every failure comes in the error envelope", async () => {
  const { id } = await newAccount()
  const { token } = await signIn(id)
  const valid = codeRequest()

  const unknown = await call("GET", "/nothing/here")
  expect(unknown.status).toBe(404)
  expect((await errorOf(unknown)).code).toBe("not_found")

  const wrong = [
    call("POST", "/device/code", { body: { ...valid, surprise: 1 } }),
    call("POST", "/device/code", { body: { installationId: "x" } }),
    call("POST", "/device/code"),
    call("PATCH", "/machine", { token, body: { surprise: 1 } }),
    call("POST", "/logout", { token, body: { surprise: 1 } }),
    call("GET", "/me?surprise=1", { token }),
  ]
  for (const response of await Promise.all(wrong)) {
    expect(response.status).toBe(400)
    expect((await errorOf(response)).code).toBe("validation")
  }
  expect((await call("GET", "/me", { token })).status).toBe(200)

  const huge = await call("POST", "/device/token", {
    body: { deviceCode: "x".repeat(20_000) },
  })
  expect(huge.status).toBe(413)
  expect((await errorOf(huge)).code).toBe("validation")
})

test("every answer names the newest tool and is never cached", async () => {
  for (const path of ["/me", "/nothing"]) {
    const response = await call("GET", path)
    expect(response.headers.get("x-latest-client-version")).toBe("9.9.9")
    expect(response.headers.get("cache-control")).toBe("no-store")
  }
})

test("deleting an account takes everything of it along", async () => {
  const { id } = await newAccount()
  await signIn(id)

  await db.delete(user).where(eq(user.id, id))

  expect(await machines.list(id)).toEqual([])
  expect(await db.select().from(bag).where(eq(bag.accountId, id))).toEqual([])
})
