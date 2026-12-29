import { randomUUID } from "node:crypto"
import { afterAll, expect, test } from "vitest"
import { client } from "../../db"
import { call } from "../../testing"
import { api } from "."

afterAll(() => client.end())

type Operation = {
  operationId: string
  summary: string
  security?: object[]
  parameters?: { name: string; in: string; required: boolean }[]
  requestBody?: {
    content: Record<string, { schema: object }>
  }
}

async function document() {
  const response = await call("GET", "/openapi.json")
  expect(response.status).toBe(200)
  expect(response.headers.get("content-type")).toMatch(/^application\/json/)
  return (await response.json()) as {
    openapi: string
    servers: { url: string }[]
    components: {
      securitySchemes: Record<string, object>
      schemas: Record<string, object>
    }
    paths: Record<string, Record<string, Operation>>
  }
}

async function operations() {
  const { paths } = await document()
  return Object.entries(paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, operation]) => ({
      name: `${method.toUpperCase()} ${path}`,
      operation,
    }))
  )
}

test("it names every route of the API and no other", async () => {
  const served = new Set(
    api.routes
      .filter(({ method }) => method !== "ALL")
      .map(({ method, path }) => `${method} ${path.replace(/:(\w+)/g, "{$1}")}`)
  )
  // The description does not describe itself.
  expect(served.delete("GET /api/v1/openapi.json")).toBe(true)
  const described = (await operations()).map(({ name }) => name)
  expect(described.sort()).toEqual([...served].sort())
})

test("each operation has a name of its own, a summary and its parameters", async () => {
  const all = await operations()
  const ids = all.map(({ operation }) => operation.operationId)
  expect(new Set(ids).size).toBe(ids.length)
  for (const { name, operation } of all) {
    expect(operation.operationId, name).toMatch(/^[a-z][A-Za-z]+$/)
    expect(operation.summary, name).toBeTruthy()
    const inPath = (operation.parameters ?? []).filter(
      (parameter) => parameter.in === "path"
    )
    expect(
      inPath.map((parameter) => `{${parameter.name}}`).sort(),
      name
    ).toEqual((name.match(/\{\w+\}/g) ?? []).sort())
    expect(inPath.every(({ required }) => required)).toBe(true)
  }
})

test("only the sign-in of a machine needs no token", async () => {
  const { servers, components } = await document()
  expect(servers).toEqual([{ url: "https://agentbag.test" }])
  expect(components.securitySchemes.machine).toMatchObject({
    type: "http",
    scheme: "bearer",
    description: expect.stringContaining("/api/v1/device/token"),
  })
  const open = (await operations()).filter(
    ({ operation }) => operation.security
  )
  expect(open.map(({ name }) => name)).toEqual([
    "POST /api/v1/device/code",
    "POST /api/v1/device/token",
  ])
  for (const { name, operation } of await operations()) {
    if (operation.security) continue
    const [method = "", path = ""] = name.split(" ")
    const address = path
      .replace("/api/v1", "")
      .replace(/\{\w+\}/g, randomUUID())
    expect((await call(method, address)).status, name).toBe(401)
  }
})

test("the patterns in it fit what the API takes, and nothing it refuses", async () => {
  const { paths } = await document()
  const body = JSON.stringify(
    paths["/api/v1/device/code"]?.post?.requestBody?.content["application/json"]
      ?.schema
  )
  const { properties } = JSON.parse(body).properties.machine
  // JSON Schema reads a pattern as JavaScript does, with the flag `u`.
  const fits = (name: string) =>
    [properties.name, ...(properties.name.allOf ?? [])]
      .flatMap(({ pattern }) => pattern ?? [])
      .every((pattern) => new RegExp(pattern, "u").test(name))
  for (const [name, isTaken] of [
    ["Ada's laptop", true],
    ["two\nlines", false],
    ["turned \u202e round", false],
  ] as const) {
    expect(fits(name), name).toBe(isTaken)
    const machine = { name, os: "linux", agents: [], cliVersion: "1.0.0" }
    const { status } = await call("POST", "/device/code", {
      body: { installationId: randomUUID(), machine },
    })
    expect(status, name).toBe(isTaken ? 200 : 400)
  }
})

test("every reference in it leads somewhere", async () => {
  const text = JSON.stringify(await document())
  const names = [...text.matchAll(/"\$ref":"([^"]+)"/g)].map(([, name]) => name)
  expect(new Set(names)).toEqual(new Set(["#/components/schemas/ApiError"]))
  expect((await document()).components.schemas.ApiError).toMatchObject({
    type: "object",
    required: ["error"],
  })
})
