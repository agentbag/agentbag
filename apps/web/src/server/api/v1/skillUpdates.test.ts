import { randomUUID } from "node:crypto"
import {
  ApiError,
  MeResponse,
  PushVersionResponse,
  UpdateSkillUpdatesResponse,
} from "@agentbag/contract"
import { afterAll, expect, test, vi } from "vitest"
import { client } from "../../db"
import * as skillUpdates from "../../services/skillUpdates"
import {
  addMachine,
  type Browser,
  call,
  countTo,
  endPro,
  goPro,
  newTool,
  Tool,
} from "../../testing"

type ServerFn = (options?: { data: unknown }) => Promise<unknown>

// There is no request in a test, and so no context of the framework. The check
// of the input, the session and everything after it are the real code.
const visitor = vi.hoisted(() => ({ headers: new Headers() }))
vi.mock("@tanstack/react-start/server", () => ({
  getRequestHeaders: () => visitor.headers,
}))
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let read = (data: unknown) => data
    const builder = {
      validator: (schema: { parse: (data: unknown) => unknown }) => {
        read = (data) => schema.parse(data)
        return builder
      },
      handler: (_call: unknown, handle: (context: object) => unknown) => ({
        __executeServer: async (options?: { data: unknown }) =>
          handle({ data: read(options?.data) }),
      }),
    }
    return builder
  },
}))
/** Where the framework's compiler puts the server's side of these functions. */
const SERVER_SIDE = "../../functions/skill-updates?tss-serverfn-split"
const functions: Record<string, ServerFn> = await import(SERVER_SIDE)
const serverFn = (name: string): ServerFn => {
  const handler = functions[`${name}_createServerFn_handler`]
  if (!handler) throw new Error(`There is no server function ${name}`)
  return handler
}

afterAll(() => client.end())

const SKILL = "skills/review/SKILL.md"
const DEFAULT = {
  enabled: false,
  agents: ["claude", "codex", "copilot"],
  dailyCap: 3,
}

const visit = (browser: Browser | null) => {
  visitor.headers = browser?.headers ?? new Headers()
}

async function errorOf(response: Response) {
  return ApiError.parse(await response.json()).error
}

async function me(token: string) {
  const response = await call("GET", "/me", { token })
  expect(response.status).toBe(200)
  return MeResponse.parse(await response.json())
}

const set = (token: string | undefined, body: object) =>
  call("PATCH", "/skill-updates", { token, body })

/** An account on Pro with the setting on, and a machine. */
async function newToolWithUpdates() {
  const made = await newTool()
  await goPro(made.account.id)
  await skillUpdates.set(made.account.id, { enabled: true })
  return made
}

/** A push that says an agent made it. */
async function pushByAgent(tool: Tool, text: string, baseSeq: number) {
  expect((await tool.upload(text)).status).toBe(204)
  return tool.call("POST", "/versions", {
    changeId: randomUUID(),
    baseSeq,
    changes: tool.changes({ [SKILL]: text }),
    message: "Updated review after a session",
    kind: "agent",
  })
}

test("a tool is told Pro for Max, with the limits of Max", async () => {
  const { account, tool } = await newTool()
  await goPro(account.id, "active", "max")
  // The tools on npm switch skill updates off for a plan they do not know.
  expect(await me(tool.token)).toMatchObject({
    plan: "pro",
    limits: { maxAccountBytes: null, bags: null, machines: null },
  })
  const answer = await set(tool.token, { enabled: true })
  expect(answer.status).toBe(200)
})

test("the setting is off until an account on Pro turns it on", async () => {
  const { account, tool } = await newTool()
  expect((await me(tool.token)).skillUpdates).toEqual(DEFAULT)

  const refused = await set(tool.token, { enabled: true })
  expect(refused.status).toBe(403)
  expect((await errorOf(refused)).code).toBe("forbidden_plan")
  expect((await me(tool.token)).skillUpdates).toEqual(DEFAULT)

  await goPro(account.id)
  const answer = await set(tool.token, { enabled: true })
  expect(answer.status).toBe(200)
  const on = { ...DEFAULT, enabled: true }
  expect(UpdateSkillUpdatesResponse.parse(await answer.json())).toEqual(on)
  // What is not named stays as it is.
  await set(tool.token, { dailyCap: 5, agents: ["codex"] })
  const changed = { enabled: true, agents: ["codex"], dailyCap: 5 }
  expect((await me(tool.token)).skillUpdates).toEqual(changed)

  await endPro(account.id)
  const after = await me(tool.token)
  expect(after).toMatchObject({ plan: "free", skillUpdates: changed })

  // On Free it can be turned off, and nothing else.
  for (const changes of [
    {},
    { enabled: true },
    { agents: ["claude"] },
    { dailyCap: 1 },
    { enabled: false, dailyCap: 1 },
  ])
    expect((await set(tool.token, changes)).status).toBe(403)
  expect((await me(tool.token)).skillUpdates).toEqual(changed)
  expect((await set(tool.token, { enabled: false })).status).toBe(200)
  const off = { ...changed, enabled: false }
  expect((await me(tool.token)).skillUpdates).toEqual(off)
})

test("a guest is refused and another account has its own setting", async () => {
  const [ada, ben] = [await newTool(), await newTool()]
  await goPro(ada.account.id)
  await goPro(ben.account.id)
  expect((await set(undefined, { enabled: true })).status).toBe(401)
  expect((await set("wrong", { enabled: true })).status).toBe(401)
  expect((await set(ada.tool.token, { enabled: true })).status).toBe(200)
  expect((await me(ben.tool.token)).skillUpdates).toEqual(DEFAULT)
  expect((await set(ada.tool.token, { dailyCap: 11 })).status).toBe(400)
  expect((await set(ada.tool.token, { accountId: "x" })).status).toBe(400)
})

test("the website's functions serve only who is signed in", async () => {
  const { account } = await newTool()
  const skillUpdateSettings = serverFn("skillUpdateSettings")
  const setSkillUpdates = serverFn("setSkillUpdates")
  const on = { enabled: true, agents: ["codex"], dailyCap: 2 }
  visit(null)
  expect(await skillUpdateSettings()).toEqual({ status: "sign_in_required" })
  expect(await setSkillUpdates({ data: on })).toEqual({
    status: "sign_in_required",
  })

  visit(account.browser)
  expect(await skillUpdateSettings()).toEqual({
    status: "ok",
    settings: DEFAULT,
    isOnPlan: false,
  })
  expect(await setSkillUpdates({ data: on })).toEqual({
    status: "forbidden_plan",
  })
  await goPro(account.id)
  expect(await setSkillUpdates({ data: on })).toEqual({
    status: "ok",
    settings: on,
  })
  await endPro(account.id)
  expect(await setSkillUpdates({ data: { enabled: false } })).toEqual({
    status: "ok",
    settings: { ...on, enabled: false },
  })
  await goPro(account.id)
  await setSkillUpdates({ data: on })
  await expect(setSkillUpdates({ data: { dailyCap: 0 } })).rejects.toThrow()
  expect(await skillUpdateSettings()).toEqual({
    status: "ok",
    settings: on,
    isOnPlan: true,
  })
})

test("two first changes at once are both kept", async () => {
  const { account } = await newTool()
  await goPro(account.id)
  await Promise.all([
    skillUpdates.set(account.id, { enabled: true }),
    skillUpdates.set(account.id, { dailyCap: 7 }),
  ])
  expect(await skillUpdates.read(account.id)).toEqual({
    ...DEFAULT,
    enabled: true,
    dailyCap: 7,
  })
})

test("a version made by an agent is listed as one and can be undone", async () => {
  const { account, tool } = await newTool()
  await tool.push({ [SKILL]: "one" }, 0)
  const refused = await pushByAgent(tool, "two", 1)
  expect(refused.status).toBe(403)
  expect((await errorOf(refused)).code).toBe("forbidden_plan")

  await goPro(account.id)
  await skillUpdates.set(account.id, { enabled: true })
  const answer = await pushByAgent(tool, "two", 1)
  expect(PushVersionResponse.parse(await answer.json()).seq).toBe(2)
  const [head] = await tool.versions()
  expect(head).toMatchObject({
    seq: 2,
    kind: "agent",
    message: "Updated review after a session",
  })
  expect(head?.machine?.id).toBe(tool.machineId)
  await tool.restore(1)
  expect(await tool.pull()).toEqual({ [SKILL]: "one" })
})

test("a version made by an agent is refused while the setting is off", async () => {
  const { account, tool } = await newTool()
  await goPro(account.id)
  await tool.push({ [SKILL]: "one" }, 0)
  // Never turned on, and then turned off again.
  for (const enabled of [null, false]) {
    if (enabled === false) {
      await skillUpdates.set(account.id, { enabled: true })
      await skillUpdates.set(account.id, { enabled })
    }
    const refused = await pushByAgent(tool, "two", 1)
    expect(refused.status).toBe(400)
    expect((await errorOf(refused)).message).toContain("turned off")
  }
  expect(await tool.versions()).toHaveLength(1)
  await tool.push({ [SKILL]: "by hand" }, 1)
})

test("an agent never wins over an edit that it has not seen", async () => {
  const { account, tool } = await newToolWithUpdates()
  const other = new Tool(await addMachine(account.id, { name: "desktop" }))
  await tool.push({ [SKILL]: "one" }, 0)
  await other.push({ [SKILL]: "by hand" }, 1)

  const answer = await pushByAgent(tool, "by an agent", 1)
  expect(answer.status).toBe(400)
  expect(await tool.versions()).toHaveLength(2)
  expect(await tool.pull()).toEqual({ [SKILL]: "by hand" })
})

test("agents make 30 versions a day at most, and people go on", async () => {
  const { account, tool } = await newToolWithUpdates()
  await tool.push({ [SKILL]: "0" }, 0)
  expect((await pushByAgent(tool, "1", 1)).status).toBe(200)
  await countTo(`agent-versions-day:${account.id}`, 29)
  expect((await pushByAgent(tool, "2", 2)).status).toBe(200)
  const over = await pushByAgent(tool, "3", 3)
  expect(over.status).toBe(429)
  expect((await errorOf(over)).code).toBe("rate_limited")
  expect(Number(over.headers.get("Retry-After"))).toBeGreaterThan(0)
  expect(await tool.versions()).toHaveLength(3)
  await tool.push({ [SKILL]: "by hand" }, 3)
})

test("agents' versions use up the allowance for all versions", async () => {
  const { account, tool } = await newToolWithUpdates()
  await tool.push({ [SKILL]: "0" }, 0)
  await countTo(`versions-day:${account.id}`, 499)
  expect((await pushByAgent(tool, "1", 1)).status).toBe(200)
  expect((await pushByAgent(tool, "2", 2)).status).toBe(429)
})
