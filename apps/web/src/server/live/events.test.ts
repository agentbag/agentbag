import { eq } from "drizzle-orm"
import { afterAll, afterEach, expect, test, vi } from "vitest"
import { client, db } from "../db"
import { session } from "../db/schema"
import * as machines from "../services/machines"
import { settings } from "../settings"
import {
  addMachine,
  type Browser,
  call,
  newTool,
  settled,
  type Tool,
} from "../testing"
import { openEvents } from "./events"

afterAll(() => client.end())
afterEach(() => vi.useRealTimers())

const SKILL = "skills/review/SKILL.md"

function request(headers: Headers) {
  return new Request(new URL("/api/events", settings.origin), { headers })
}

/** One open page of the dashboard. */
async function open(browser: Browser) {
  const response = await openEvents(request(browser.headers))
  expect(response.status).toBe(200)
  expect(response.headers.get("content-type")).toBe("text/event-stream")
  const reader = response.body?.getReader()
  if (!reader) throw new Error("The answer has no body")
  const next = async () => {
    const { value, done } = await reader.read()
    return done ? null : new TextDecoder().decode(value)
  }
  expect(await next()).toBe(": open\n\n")
  return { next, close: () => reader.cancel() }
}

const eventOf = ({ bagId }: Tool) => `event: bag\ndata: ${bagId}\n\n`

test("a page hears about the bags of its own account only", async () => {
  const [ada, bob] = [await newTool(), await newTool()]
  const pages = [
    await open(ada.account.browser),
    await open(ada.account.browser),
    await open(bob.account.browser),
  ] as const

  await ada.tool.push({ [SKILL]: "one" }, 0)
  await bob.tool.push({ [SKILL]: "one" }, 0)

  expect(await pages[0].next()).toBe(eventOf(ada.tool))
  expect(await pages[1].next()).toBe(eventOf(ada.tool))
  // Ada's push came first, so it would be here if it had been passed on.
  expect(await pages[2].next()).toBe(eventOf(bob.tool))

  // A push that changes nothing says nothing, an undo does.
  await ada.tool.push({ [SKILL]: "one" }, 1)
  await ada.tool.push({ [SKILL]: "two" }, 1)
  await ada.tool.restore(1)
  expect(await pages[0].next()).toBe(eventOf(ada.tool))
  expect(await pages[0].next()).toBe(eventOf(ada.tool))
  for (const page of pages) await page.close()
})

test("a page hears when a machine comes, gets a name or goes", async () => {
  const [ada, bob] = [await newTool(), await newTool()]
  const [page, other] = [
    await open(ada.account.browser),
    await open(bob.account.browser),
  ]
  const { machineId } = await addMachine(ada.account.id, { name: "desktop" })
  expect(await page.next()).toBe(eventOf(ada.tool))
  await machines.rename(ada.account.id, machineId, "Desk")
  expect(await page.next()).toBe(eventOf(ada.tool))
  await machines.remove(ada.account.id, machineId)
  expect(await page.next()).toBe(eventOf(ada.tool))

  // Nothing of it reached the other account.
  await bob.tool.push({ [SKILL]: "one" }, 0)
  expect(await other.next()).toBe(eventOf(bob.tool))
  await page.close()
  await other.close()
})

test("a page hears of the agents of a machine, and not of every sync", async () => {
  const { account, tool } = await newTool()
  const { token, machineId } = tool
  const sync = (body: object) => call("PATCH", "/machine", { token, body })
  await sync({ agents: ["codex"] })
  const page = await open(account.browser)
  const agentReports = [{ agent: "codex", state: "synced" }]
  const choice = { agent: "codex", on: false }

  await sync({ agents: ["codex"], agentReports })
  expect(await page.next()).toBe(eventOf(tool))
  // The same again is no news, so the next event is the choice.
  const refetched = vi.fn()
  const next = page.next().then((event) => {
    refetched()
    return event
  })
  await sync({ agents: ["codex"], agentReports })
  await settled()
  expect(refetched).not.toHaveBeenCalled()
  await machines.chooseAgent(account.id, machineId, choice)
  expect(await next).toBe(eventOf(tool))
  await sync({ agentChoice: { ...choice, on: true } })
  expect(await page.next()).toBe(eventOf(tool))
  await page.close()
})

test("only a signed-in browser may listen", async () => {
  const { tool } = await newTool()
  for (const headers of [
    new Headers(),
    new Headers({ authorization: `Bearer ${tool.token}` }),
  ]) {
    const response = await openEvents(request(headers))
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({
      error: { code: "unauthorized" },
    })
  }
})

test("a page gets a heartbeat until its session ends", async () => {
  const { account } = await newTool()
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
  const page = await open(account.browser)

  vi.advanceTimersByTime(25_000)
  expect(await page.next()).toBe(": still here\n\n")

  await db.delete(session).where(eq(session.userId, account.id))
  vi.advanceTimersByTime(25_000)
  expect(await page.next()).toBeNull()
})
