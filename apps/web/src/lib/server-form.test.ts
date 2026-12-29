// biome-ignore-all lint/suspicious/noTemplateCurlyInString: placeholders of the bag
import { expect, test } from "vitest"
import {
  EMPTY_SERVER,
  readServerForm,
  serverFormOf,
  withoutCredentials,
} from "./server-form"

const command = {
  ...EMPTY_SERVER,
  name: "db",
  command: " npx ",
  args: "-y\ndb-mcp@1.0.0\n\n--dir=/a b\n",
  env: "DB_URL=postgres://x?a=b\n\nDB_PASSWORD=${DB_PASSWORD}",
}

test("a form becomes a server, and the server the same form", () => {
  const server = {
    name: "db",
    transport: "stdio" as const,
    command: "npx",
    args: ["-y", "db-mcp@1.0.0", "--dir=/a b"],
    env: { DB_URL: "postgres://x?a=b", DB_PASSWORD: "${DB_PASSWORD}" },
  }
  expect(readServerForm(command)).toEqual({ server })
  const form = serverFormOf(server)
  expect(form && readServerForm(form)).toEqual({ server })

  const remote = {
    name: "docs",
    transport: "http" as const,
    url: "https://example.com/mcp",
    headers: { Authorization: "Bearer ${DOCS_TOKEN}" },
  }
  const filled = serverFormOf(remote)
  expect(filled?.headers).toBe("Authorization: Bearer ${DOCS_TOKEN}")
  expect(filled && readServerForm(filled)).toEqual({ server: remote })
})

test("what the form has no field for stays, and the other kind's fields go", () => {
  const before = {
    name: "db",
    transport: "stdio" as const,
    command: "npx",
    startupSeconds: 20,
  }
  const form = serverFormOf(before)
  expect(form && readServerForm(form, before)).toEqual({ server: before })
  const remote = {
    ...EMPTY_SERVER,
    name: "db",
    transport: "http" as const,
    command: "npx",
    url: "https://example.com",
  }
  expect(readServerForm(remote, before)).toEqual({
    server: {
      name: "db",
      transport: "http",
      url: "https://example.com",
      startupSeconds: 20,
    },
  })
})

test("a server that the form would change is not shown in it", () => {
  const server = { name: "db", transport: "stdio", command: "npx" }
  expect(serverFormOf({ ...server, args: ["two\nlines"] })).toBeNull()
  expect(serverFormOf({ ...server, args: [""] })).toBeNull()
  expect(serverFormOf({ ...server, transport: "pigeon" })).toBeNull()
})

test.each([
  [{ command: " " }, "command"],
  [{ env: "JUST_A_NAME" }, "env"],
  [{ transport: "http" as const, url: "example.com" }, "url"],
  [
    { transport: "sse" as const, url: "https://a.com", headers: "nothing" },
    "headers",
  ],
])("%o has a problem in %s", (fields, field) => {
  const read = readServerForm({ ...command, ...fields })
  expect(read).toMatchObject({ problem: { field } })
})

test("a line that is refused is not repeated whole: it may be a secret", () => {
  const read = readServerForm({ ...command, env: "hunter2hunter2hunter2" })
  expect(JSON.stringify(read)).not.toContain("hunter2hunter2")
})

test("a credential that is written out gets a placeholder", () => {
  const server = { name: "db", transport: "stdio", command: "npx" }
  const env = { DB_PASSWORD: "hunter2", LOG: "debug" }
  expect(withoutCredentials({ ...server, env })).toEqual({
    server: {
      ...server,
      env: { DB_PASSWORD: "${DB_DB_PASSWORD}", LOG: "debug" },
    },
    added: ["DB_DB_PASSWORD"],
  })
  expect(
    withoutCredentials({ ...server, env: { DB_PASSWORD: "${MY_OWN}" } })
  ).toBeNull()
})
