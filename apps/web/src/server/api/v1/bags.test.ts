import { randomBytes, randomUUID } from "node:crypto"
import {
  ApiError,
  CreateBagResponse,
  DEFAULT_LIMITS,
  ListBagsResponse,
  PLAN_LIMITS,
} from "@agentbag/contract"
import { eq } from "drizzle-orm"
import { afterAll, expect, test } from "vitest"
import { client, db } from "../../db"
import { blob } from "../../db/schema"
import {
  addMachine,
  call,
  countTo,
  endPro,
  goPro,
  newAddress,
  newTool,
  sha256,
  Tool,
} from "../../testing"

afterAll(() => client.end())

const SKILL = "skills/review/SKILL.md"

async function errorOf(response: Response) {
  return ApiError.parse(await response.json()).error
}

async function refusal(answer: Promise<Response>) {
  const response = await answer
  return [response.status, (await errorOf(response)).code]
}

async function listBags(token: string) {
  const response = await call("GET", "/bags", { token })
  return ListBagsResponse.parse(await response.json()).bags
}

function createBag(token: string, name: string) {
  return call("POST", "/bags", { token, body: { name } })
}

async function newBag(token: string, name: string) {
  const response = await createBag(token, name)
  expect(response.status).toBe(201)
  return CreateBagResponse.parse(await response.json())
}

/** Rows whose size is only claimed, to reach a limit without the bytes. */
async function fakeBlobs(accountId: string, sizes: number[]) {
  const rows = sizes.map((size) => ({
    accountId,
    sha256: sha256(randomUUID()),
    size,
    bytes: Buffer.from("x"),
  }))
  await db.insert(blob).values(rows)
  return rows.map(({ sha256 }, i) => ({
    path: `hooks/scripts/${i}.bin`,
    op: "put" as const,
    sha256,
    size: 0,
  }))
}

test("bags are listed oldest first and made on Pro", async () => {
  const { account, tool } = await newTool()
  await tool.push({ [SKILL]: "one" }, 0)
  const personal = { id: tool.bagId, name: "Personal", slug: "personal" }
  expect(await listBags(tool.token)).toEqual([
    { ...personal, seq: 1, readOnly: false },
  ])
  expect(await refusal(createBag(tool.token, "Work"))).toEqual([
    403,
    "forbidden_plan",
  ])

  await goPro(account.id)
  const work = await newBag(tool.token, "Café & Work")
  expect(work).toMatchObject({ name: "Café & Work", slug: "cafe-work", seq: 0 })
  expect((await newBag(tool.token, "cafe work")).slug).toBe("cafe-work-2")
  expect((await newBag(tool.token, "عمل")).slug).toBe("bag")
  expect((await newBag(tool.token, "x".repeat(64))).slug.length).toBeLessThan(
    65
  )
  expect(await listBags(tool.token)).toHaveLength(5)
  expect((await listBags(tool.token))[1]).toEqual(work)
})

test("bags made at once get a slug each", async () => {
  const { account, tool } = await newTool()
  await goPro(account.id)
  const answers = await Promise.all(
    Array.from({ length: 4 }, () => createBag(tool.token, "Same"))
  )
  expect(answers.map(({ status }) => status)).toEqual([201, 201, 201, 201])
  const slugs = (await listBags(tool.token)).map(({ slug }) => slug)
  expect(new Set(slugs).size).toBe(5)
})

test("a read-only bag can be read and not written", async () => {
  const { account, tool } = await newTool()
  await goPro(account.id)
  const work = tool.on((await newBag(tool.token, "Work")).id)
  await work.push({ [SKILL]: "one" }, 0)
  await endPro(account.id)

  expect((await listBags(tool.token))[1]).toMatchObject({ readOnly: true })
  expect(await work.pull()).toEqual({ [SKILL]: "one" })
  expect(await work.versions()).toHaveLength(1)
  for (const write of [
    work.upload("two"),
    work.send([{ path: SKILL, op: "delete" }], 1),
    work.tryRestore(1),
  ]) {
    expect(await refusal(write)).toEqual([403, "forbidden_plan"])
  }
  await tool.push({ [SKILL]: "personal" }, 0)
})

test("a read-only machine pulls and does not write", async () => {
  const { account, tool } = await newTool()
  await goPro(account.id)
  await tool.push({ [SKILL]: "one" }, 0)
  await addMachine(account.id)
  await addMachine(account.id)
  await endPro(account.id)

  expect(await tool.pull()).toEqual({ [SKILL]: "one" })
  for (const write of [
    tool.upload("two"),
    tool.send([{ path: SKILL, op: "delete" }], 1),
    tool.tryRestore(1),
    createBag(tool.token, "Work"),
  ]) {
    expect(await refusal(write)).toEqual([403, "forbidden_plan"])
  }
})

test("a guest gets 401 and another account 404 on every route", async () => {
  const { tool } = await newTool()
  await tool.push({ [SKILL]: "one" }, 0)
  const bob = await newTool()
  const intruder = bob.tool.on(tool.bagId)
  const guest = new Tool({ ...tool, token: randomBytes(32).toString("hex") })
  const attempts = (as: Tool) => [
    as.call("GET", "/head"),
    as.call("GET", "/resolved"),
    as.call("GET", "/versions"),
    as.call("POST", "/blobs/missing", { sha256: [sha256("one")] }),
    as.call("POST", "/blobs/fetch", { sha256: [sha256("one")] }),
    as.upload("two"),
    as.send([{ path: SKILL, op: "delete" }], 1),
    as.tryRestore(1),
  ]

  for (const attempt of attempts(intruder)) {
    expect(await refusal(attempt)).toEqual([404, "not_found"])
  }
  for (const attempt of [
    ...attempts(guest),
    call("GET", "/bags"),
    call("POST", "/bags", { body: { name: "Work" } }),
  ]) {
    expect(await refusal(attempt)).toEqual([401, "unauthorized"])
  }
  expect(await tool.versions()).toHaveLength(1)
  expect(await listBags(bob.tool.token)).toHaveLength(1)
})

test("a blob must have the hash in its address", async () => {
  const { tool } = await newTool()
  expect(await refusal(tool.upload("one", sha256("two")))).toEqual([
    422,
    "hash_mismatch",
  ])
  expect((await tool.upload("one", "not a hash")).status).toBe(400)
  for (let i = 0; i < 2; i++) {
    expect((await tool.upload("one")).status).toBe(204)
  }
})

test("a blob with a key in it is refused without repeating it", async () => {
  const { account, tool } = await newTool()
  const key = `ghp_${randomBytes(18).toString("hex")}`

  const response = await tool.upload(`first line\ntoken: ${key}\n`)

  expect(response.status).toBe(422)
  const text = await response.text()
  expect(text).not.toContain(key)
  const { code, details } = ApiError.parse(JSON.parse(text)).error
  expect(code).toBe("secret_detected")
  expect(details).toEqual({ rules: [expect.any(String)] })
  expect(
    await db.select().from(blob).where(eq(blob.accountId, account.id))
  ).toEqual([])
})

test("a file over the limit is refused, whatever its length says", async () => {
  const { tool } = await newTool()
  const { maxFileBytes } = DEFAULT_LIMITS
  const largest = Buffer.alloc(maxFileBytes, "a")
  expect((await tool.upload(largest)).status).toBe(204)
  const larger = Buffer.alloc(maxFileBytes + 1, "a")
  const headers = { "content-length": "1" }
  const path = `/blobs/${sha256(larger)}`
  expect(await refusal(tool.call("PUT", path, larger, headers))).toEqual([
    413,
    "too_large",
  ])
})

test("an account has only as much room as its plan gives", async () => {
  const { account, tool } = await newTool()
  await tool.push({ [SKILL]: "one" }, 0)
  await fakeBlobs(account.id, [PLAN_LIMITS.free.maxAccountBytes - 5])

  expect(await refusal(tool.upload("two"))).toEqual([413, "storage_full"])
  // What is there already takes no room.
  expect((await tool.upload("one")).status).toBe(204)

  // Back on Free with too much stored: nothing is added, deleting works.
  await goPro(account.id)
  await tool.upload("more than fits")
  await endPro(account.id)
  const add = tool.changes({ "instructions/shared.md": "more than fits" })
  expect(await refusal(tool.send(add, 1))).toEqual([413, "storage_full"])
  expect((await tool.push({ [SKILL]: null }, 1)).seq).toBe(2)
})

test("a bag's limits hold for the stored sizes, not the claimed ones", async () => {
  const { account, tool } = await newTool()
  const { maxBagBytes, maxBagFiles, maxFileBytes } = DEFAULT_LIMITS
  const heavy = await fakeBlobs(account.id, [
    ...Array(maxBagBytes / maxFileBytes).fill(maxFileBytes),
    1,
  ])
  expect(await refusal(tool.send(heavy, 0))).toEqual([400, "validation"])
  expect((await tool.send(heavy.slice(0, -1), 0)).status).toBe(200)
  expect((await tool.resolved()).own[heavy[0]?.path ?? ""]).toMatchObject({
    size: maxFileBytes,
  })

  const other = await newTool()
  const [huge] = await fakeBlobs(other.account.id, [maxFileBytes + 1])
  if (!huge) throw new Error("No blob")
  expect(await refusal(other.tool.send([huge], 0))).toEqual([413, "too_large"])
  await other.tool.upload("x")
  const many = Object.fromEntries(
    Array.from({ length: maxBagFiles + 1 }, (_, i) => [
      `hooks/scripts/${i}`,
      "x",
    ])
  )
  const changes = other.tool.changes(many)
  expect(await refusal(other.tool.send(changes, 0))).toEqual([
    400,
    "validation",
  ])
  expect((await other.tool.send(changes.slice(1), 0)).status).toBe(200)
})

test("a machine and an address are slowed down", async () => {
  const { tool } = await newTool()
  await tool.resolved()
  await countTo(`machine:${tool.machineId}`, 600)
  const refused = await tool.call("GET", "/head")
  expect(refused.status).toBe(429)
  expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0)
  expect(refused.headers.get("cache-control")).toBe("no-store")
  expect((await errorOf(refused)).code).toBe("rate_limited")

  // Uploads have their own count.
  expect((await tool.upload("one")).status).toBe(204)
  await countTo(`machine-uploads:${tool.machineId}`, 2000)
  expect((await tool.upload("one")).status).toBe(429)

  const address = newAddress()
  const ask = () => call("GET", "/bags", { address })
  expect((await ask()).status).toBe(401)
  await countTo(`api:${address}`, 6000)
  expect((await ask()).status).toBe(429)
})

test("the API describes itself", async () => {
  const response = await call("GET", "/openapi.json")
  expect(response.status).toBe(200)
  const { openapi, paths } = await response.json()
  expect(openapi).toMatch(/^3\.1/)
  expect(Object.keys(paths).sort()).toEqual([
    "/api/v1/bags",
    "/api/v1/bags/{id}/blobs/fetch",
    "/api/v1/bags/{id}/blobs/missing",
    "/api/v1/bags/{id}/blobs/{sha256}",
    "/api/v1/bags/{id}/head",
    "/api/v1/bags/{id}/packs",
    "/api/v1/bags/{id}/packs/{slug}",
    "/api/v1/bags/{id}/resolved",
    "/api/v1/bags/{id}/versions",
    "/api/v1/bags/{id}/versions/{seq}/restore",
    "/api/v1/device/code",
    "/api/v1/device/token",
    "/api/v1/logout",
    "/api/v1/machine",
    "/api/v1/me",
    "/api/v1/packs",
    "/api/v1/skill-updates",
  ])
  expect(paths["/api/v1/me"].get.security).toBeUndefined()
  expect(paths["/api/v1/device/code"].post.security).toEqual([])
})
