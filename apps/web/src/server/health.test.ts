import { once } from "node:events"
import { type AddressInfo, createServer } from "node:net"
import postgres from "postgres"
import { afterAll, afterEach, expect, test, vi } from "vitest"
import { client } from "./db"
import { healthResponse } from "./health"

afterAll(() => client.end())
afterEach(() => vi.unstubAllEnvs())

test("answers 200 with the build revision while the database answers", async () => {
  vi.stubEnv("APP_REVISION", "abc1234")

  const response = await healthResponse(client)

  expect(response.status).toBe(200)
  expect(response.headers.get("cache-control")).toBe("no-store")
  expect(await response.json()).toEqual({ status: "ok", version: "abc1234" })
})

test("calls the version dev when no revision was built in", async () => {
  vi.stubEnv("APP_REVISION", undefined)

  const response = await healthResponse(client)

  expect(await response.json()).toEqual({ status: "ok", version: "dev" })
})

test("answers 503 when the database refuses the connection", async () => {
  const unreachable = postgres("postgres://postgres@127.0.0.1:1/none")

  const response = await healthResponse(unreachable)
  await unreachable.end({ timeout: 0 })

  expect(response.status).toBe(503)
  expect(response.headers.get("cache-control")).toBe("no-store")
  expect(await response.json()).toEqual({ status: "unavailable" })
})

test("answers 503 when the database does not reply in time", async () => {
  const silent = createServer().listen(0, "127.0.0.1")
  await once(silent, "listening")
  const { port } = silent.address() as AddressInfo
  const unanswered = postgres({ host: "127.0.0.1", port })

  const response = await healthResponse(unanswered, 100)
  await unanswered.end({ timeout: 0 })
  silent.close()

  expect(response.status).toBe(503)
})
