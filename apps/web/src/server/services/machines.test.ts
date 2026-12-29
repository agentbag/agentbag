import { randomUUID } from "node:crypto"
import {
  type BagPart,
  MeResponse,
  UpdateMachineResponse,
} from "@agentbag/contract"
import { eq } from "drizzle-orm"
import { afterAll, expect, test } from "vitest"
import { client, db } from "../db"
import { bag } from "../db/schema"
import {
  addMachine,
  call,
  endPro,
  goPro,
  newAccount,
  settled,
} from "../testing"
import * as audit from "./audit"
import * as bags from "./bags"
import * as machines from "./machines"

afterAll(() => client.end())

/** An account that is back on Free with machines a, b and c, in that order. */
async function threeMachines() {
  const { id } = await newAccount()
  await goPro(id)
  const a = await addMachine(id, { name: "a" })
  const b = await addMachine(id, { name: "b" })
  const c = await addMachine(id, { name: "c" })
  await endPro(id)
  return { id, a, b, c }
}

const writable = async (accountId: string) =>
  (await machines.list(accountId))
    .filter(({ readOnly }) => !readOnly)
    .map(({ name }) => name)
    .sort()

test("a machine is renamed, and that is noted", async () => {
  const { id } = await newAccount()
  const { machineId, token } = await addMachine(id, { name: "laptop" })
  expect(await machines.rename(id, machineId, "Work laptop")).toBe(true)
  expect(await machines.list(id)).toMatchObject([{ name: "Work laptop" }])
  expect((await audit.list(id))[0]).toMatchObject({
    kind: "machine_renamed",
    details: { machine: "Work laptop", before: "laptop" },
  })
  // It stays signed in, and its next sync does not take the name back.
  const synced = await call("PATCH", "/machine", {
    token,
    body: { agents: ["codex"], cliVersion: "1.0.1" },
  })
  expect(await synced.json()).toMatchObject({ name: "Work laptop" })
})

test("the chosen machines may write, and the others not", async () => {
  const { id, a, b, c } = await threeMachines()
  expect(await writable(id)).toEqual(["b", "c"])

  await machines.chooseWritable(id, [a.machineId, b.machineId])

  expect(await writable(id)).toEqual(["a", "b"])
  expect((await audit.list(id))[0]).toMatchObject({
    kind: "machines_chosen",
    details: { machines: "a, b" },
  })
  // A sync of the machine that was not chosen does not win its place back.
  await call("PATCH", "/machine", { token: c.token, body: {} })
  expect(await writable(id)).toEqual(["a", "b"])
})

test("a choice gives out exactly the places of the plan", async () => {
  const { id, a, b, c } = await threeMachines()
  const choose = (...ids: string[]) => machines.chooseWritable(id, ids)
  const wrong = { code: "validation" }
  await expect(choose(a.machineId)).rejects.toMatchObject(wrong)
  await expect(
    choose(a.machineId, b.machineId, c.machineId)
  ).rejects.toMatchObject(wrong)
  await expect(choose(a.machineId, randomUUID())).rejects.toMatchObject({
    code: "not_found",
  })
  // One that signed out has no place to give.
  await machines.signOut(id, a.machineId)
  await expect(choose(a.machineId, b.machineId)).rejects.toMatchObject({
    code: "not_found",
  })
  expect(await writable(id)).toEqual(["a", "b", "c"])

  await goPro(id)
  await expect(choose(b.machineId, c.machineId)).rejects.toMatchObject(wrong)
})

test("nobody touches the machines of another account", async () => {
  const { id, a, b } = await threeMachines()
  const bob = await newAccount()
  expect(await machines.rename(bob.id, a.machineId, "mine")).toBe(false)
  expect(await machines.remove(bob.id, a.machineId)).toBe(false)
  await expect(
    machines.chooseWritable(bob.id, [a.machineId, b.machineId])
  ).rejects.toMatchObject({ code: "not_found" })
  expect((await machines.list(id)).map(({ name }) => name)).toEqual([
    "c",
    "b",
    "a",
  ])
  expect(await writable(id)).toEqual(["b", "c"])
  expect((await call("GET", "/me", { token: a.token })).status).toBe(200)
})

test("a name that the user gave outlasts a sign-in", async () => {
  const { id } = await newAccount()
  const installationId = randomUUID()
  const first = await addMachine(id, { installationId, name: "laptop" })
  // Until then the machine's own name counts.
  await addMachine(id, { installationId, name: "laptop.local" })
  expect(await machines.list(id)).toMatchObject([{ name: "laptop.local" }])

  await machines.rename(id, first.machineId, "Work laptop")
  const again = await addMachine(id, { installationId, name: "laptop" })
  expect(again.machineId).toBe(first.machineId)
  expect(await machines.list(id)).toMatchObject([{ name: "Work laptop" }])
  const synced = await call("PATCH", "/machine", {
    token: again.token,
    body: { name: "laptop" },
  })
  expect(await synced.json()).toMatchObject({ name: "Work laptop" })
})

test("a sync that began before a choice does not change it", async () => {
  const { id, a, b, c } = await threeMachines()
  // The request of machine c was let in while c could still write.
  const seen = await machines.authenticate(c.token)
  expect(seen?.readOnly).toBe(false)
  await machines.chooseWritable(id, [a.machineId, b.machineId])

  if (!seen) throw new Error("The machine is not signed in")
  expect(await machines.update(seen, {})).toMatchObject({ readOnly: true })
  expect(await writable(id)).toEqual(["a", "b"])
})

test("a machine that turns to a bag being deleted is told so", async () => {
  const { id } = await newAccount()
  await goPro(id)
  const { token } = await addMachine(id)
  const { id: bagId } = await bags.create(id, null, "Old")
  let answer: Promise<Response> | undefined
  await db.transaction(async (tx) => {
    await tx.delete(bag).where(eq(bag.id, bagId))
    // It finds the bag, and waits for what becomes of it.
    answer = call("PATCH", "/machine", { token, body: { bagId } })
    await settled()
  })
  const response = await answer
  expect(response?.status).toBe(404)
  expect(await response?.json()).toMatchObject({ error: { code: "not_found" } })
})

/** A signed-in machine whose tool found these agents. */
async function withAgents(accountId: string, agents = ["claude", "codex"]) {
  const machine = await addMachine(accountId)
  const patch = (body: object) =>
    call("PATCH", "/machine", { token: machine.token, body })
  expect((await patch({ agents })).status).toBe(200)
  const me = async () => {
    const response = await call("GET", "/me", { token: machine.token })
    return MeResponse.parse(await response.json()).machine
  }
  const off = async () => (await me()).agentsOff
  const partsOff = async () => (await me()).partsOff
  return { ...machine, patch, off, partsOff }
}

test("the owner switches an agent off, and the machine is told", async () => {
  const { id } = await newAccount()
  const laptop = await withAgents(id)
  const desk = await withAgents(id)
  const choose = (agent: string, on: boolean) =>
    machines.chooseAgent(id, laptop.machineId, { agent, on })

  expect(await choose("codex", false)).toBe(true)
  expect(await choose("codex", false)).toBe(true)
  expect(await laptop.off()).toEqual(["codex"])
  expect(await desk.off()).toEqual([])
  // Neither a sync nor another sign-in takes the choice back.
  await laptop.patch({ agents: ["claude", "codex", "copilot"] })
  expect(await laptop.off()).toEqual(["codex"])
  expect(await choose("codex", true)).toBe(true)
  expect(await laptop.off()).toEqual([])
})

test("nobody switches the agents of another account's machine", async () => {
  const [ada, bob] = [await newAccount(), await newAccount()]
  const laptop = await withAgents(ada.id)
  const choice = { agent: "codex", on: false }
  expect(await machines.chooseAgent(bob.id, laptop.machineId, choice)).toBe(
    false
  )
  expect(await laptop.off()).toEqual([])

  // A machine speaks for itself only: there is no way to name another one.
  const stranger = await withAgents(bob.id)
  const named = { id: laptop.machineId, agentChoice: choice }
  expect((await stranger.patch(named)).status).toBe(400)
  expect((await stranger.patch({ agentChoice: choice })).status).toBe(200)
  expect(await laptop.off()).toEqual([])
  expect(await stranger.off()).toEqual(["codex"])
  expect(await machines.list(bob.id)).toMatchObject([
    { id: stranger.machineId },
  ])

  const guest = await call("PATCH", "/machine", {
    body: { agentChoice: choice },
  })
  expect(guest.status).toBe(401)
  await machines.signOut(ada.id, laptop.machineId)
  expect((await laptop.patch({ agentChoice: choice })).status).toBe(401)
})

test("the tool chooses, and says what it did with each agent", async () => {
  const { id } = await newAccount()
  const { patch } = await withAgents(id)
  const answer = await patch({ agentChoice: { agent: "codex", on: false } })
  expect(UpdateMachineResponse.parse(await answer.json()).agentsOff).toEqual([
    "codex",
  ])
  const writtenAt = "2026-12-01T10:00:00.000Z"
  const agentReports = [
    { agent: "claude", state: "synced", writtenAt },
    { agent: "codex", state: "off", sharedWith: ["copilot"] },
  ]
  expect((await patch({ agentReports })).status).toBe(200)
  expect(await machines.list(id)).toMatchObject([
    { agentsOff: ["codex"], agentReports },
  ])
  // A machine whose clock is wrong wrote nothing in the future.
  const later = "2999-01-01T00:00:00.000Z"
  await patch({
    agentReports: [{ agent: "claude", state: "synced", writtenAt: later }],
  })
  const [stored] = await machines.list(id)
  const written = stored?.agentReports?.[0]?.writtenAt ?? later
  expect(Date.parse(written)).toBeLessThanOrEqual(Date.now())
})

test("a tool from before the choice syncs as before", async () => {
  const { id } = await newAccount()
  const { token, machineId } = await addMachine(id)
  await call("PATCH", "/machine", { token, body: { agents: ["claude"] } })
  await machines.chooseAgent(id, machineId, { agent: "claude", on: false })
  const body = { agents: ["claude"], cliVersion: "0.9.0" }
  expect((await call("PATCH", "/machine", { token, body })).status).toBe(200)
  expect(await machines.list(id)).toMatchObject([
    { agents: ["claude"], agentsOff: ["claude"], agentReports: null },
  ])
})

test("an agent that nobody knows is stored, and one that is not there refused", async () => {
  const { id } = await newAccount()
  const { machineId, patch, off } = await withAgents(id, ["claude", "newagent"])
  const agentReports = [{ agent: "newagent", state: "newstate" }]
  expect((await patch({ agentReports })).status).toBe(200)

  const missing = { agent: "codex", on: false }
  expect(await machines.chooseAgent(id, machineId, missing)).toBe(false)
  expect((await patch({ agentChoice: missing })).status).toBe(400)
  const odd = { agent: "../x", on: false }
  expect((await patch({ agentChoice: odd })).status).toBe(400)
  expect(await off()).toEqual([])
})

test("the owner chooses what a machine syncs, and the machine is told", async () => {
  const { id } = await newAccount()
  const laptop = await withAgents(id)
  const desk = await withAgents(id)
  const choose = (part: BagPart, on: boolean) =>
    machines.choosePart(id, laptop.machineId, { part, on })

  // Memory and plugins wait for a yes. Everything else is on.
  expect(await laptop.partsOff()).toEqual(["memory", "plugins"])
  expect(await choose("plugins", true)).toBe(true)
  expect(await laptop.partsOff()).toEqual(["memory"])
  expect(await choose("plugins", false)).toBe(true)
  expect(await choose("skills", false)).toBe(true)
  expect(await choose("skills", false)).toBe(true)
  expect(await choose("memory", true)).toBe(true)
  expect(await laptop.partsOff()).toEqual(["plugins", "skills"])
  expect(await desk.partsOff()).toEqual(["memory", "plugins"])
  await laptop.patch({ agents: ["claude"] })
  expect(await laptop.partsOff()).toEqual(["plugins", "skills"])

  // The same from the machine itself, with what it did.
  const partReports = [
    { part: "skills", state: "synced" },
    { part: "later", state: "off" },
  ]
  const partChoice = { part: "skills", on: true }
  const answer = await laptop.patch({ partChoice, partReports })
  expect(UpdateMachineResponse.parse(await answer.json()).partsOff).toEqual([
    "plugins",
  ])
  expect(await machines.list(id)).toContainEqual(
    expect.objectContaining({
      id: laptop.machineId,
      partsOff: ["plugins"],
      partReports,
    })
  )
  const unknown = { partChoice: { part: "later", on: true } }
  expect((await laptop.patch(unknown)).status).toBe(400)
})

test("nobody chooses what another account's machine syncs", async () => {
  const [ada, bob] = [await newAccount(), await newAccount()]
  const laptop = await withAgents(ada.id)
  const stranger = await withAgents(bob.id)
  const partChoice = { part: "memory" as const, on: true }
  expect(await machines.choosePart(bob.id, laptop.machineId, partChoice)).toBe(
    false
  )
  const named = { id: laptop.machineId, partChoice }
  expect((await stranger.patch(named)).status).toBe(400)
  expect((await stranger.patch({ partChoice })).status).toBe(200)
  expect(
    (await call("PATCH", "/machine", { body: { partChoice } })).status
  ).toBe(401)
  expect(await laptop.partsOff()).toEqual(["memory", "plugins"])
})

test("a tool from before the parts syncs as before", async () => {
  const { id } = await newAccount()
  const { patch, machineId } = await withAgents(id)
  await machines.choosePart(id, machineId, { part: "hooks", on: false })
  const agentReports = [{ agent: "claude", state: "synced" }]
  expect((await patch({ agents: ["claude"], agentReports })).status).toBe(200)
  expect(await machines.list(id)).toMatchObject([
    { partsOff: ["memory", "plugins", "hooks"], partReports: null },
  ])
})
