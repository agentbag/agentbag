import { randomUUID } from "node:crypto"
import { and, eq, sql } from "drizzle-orm"
import { afterAll, expect, test } from "vitest"
import { client, db } from "../db"
import { bagChange, bagVersion, blob, machine } from "../db/schema"
import { removeOldHistory } from "../jobs/blobs"
import {
  addMachine,
  endPro,
  goPro,
  newAccount,
  newTool,
  sha256,
} from "../testing"
import * as audit from "./audit"
import * as bags from "./bags"
import * as machines from "./machines"
import * as profile from "./profile"

afterAll(() => client.end())

const namesOf = async (accountId: string) =>
  (await bags.list(accountId)).map(({ name }) => name)

test("a bag is renamed and keeps its address", async () => {
  const { id } = await newAccount()
  const [first] = await bags.list(id)
  await bags.rename(id, first?.id ?? "", "Work")
  expect(await bags.list(id)).toMatchObject([
    { id: first?.id, name: "Work", slug: "personal" },
  ])
})

test("a bag is deleted with its history, and its contents are freed", async () => {
  const { account, tool } = await newTool()
  await goPro(account.id)
  const work = await bags.create(account.id, null, "Work")
  const text = `only in this bag ${randomUUID()}`
  await tool.on(work.id).push({ "instructions/shared.md": text }, 0)

  expect(await bags.remove(account.id, work.id)).toEqual({
    status: "deleted",
    name: "Work",
  })

  expect(await namesOf(account.id)).toEqual(["Personal"])
  for (const table of [bagVersion, bagChange]) {
    expect(
      await db.select().from(table).where(eq(table.bagId, work.id))
    ).toEqual([])
  }
  const contents = () =>
    db
      .select({ sha256: blob.sha256 })
      .from(blob)
      .where(and(eq(blob.accountId, account.id), eq(blob.sha256, sha256(text))))
  expect(await contents()).toHaveLength(1)
  await db
    .update(blob)
    .set({ lastNeededAt: sql`now() - interval '2 days'` })
    .where(eq(blob.accountId, account.id))
  await removeOldHistory()
  expect(await contents()).toEqual([])
  expect(await audit.list(account.id)).toMatchObject([
    { kind: "bag_deleted", details: { bag: "Work" } },
    { kind: "machine_added" },
    { kind: "signed_in" },
  ])
})

test("the last bag stays, also when both are deleted at once", async () => {
  const { id } = await newAccount()
  const [first] = await bags.list(id)
  expect(await bags.remove(id, first?.id ?? "")).toEqual({ status: "last" })

  await goPro(id)
  const second = await bags.create(id, null, "Work")
  const answers = await Promise.all([
    bags.remove(id, first?.id ?? ""),
    bags.remove(id, second.id),
  ])
  expect(answers.map(({ status }) => status).sort()).toEqual([
    "deleted",
    "last",
  ])
  expect(await bags.list(id)).toHaveLength(1)
})

test("a bag that machines follow stays, and they are named", async () => {
  const { account, tool } = await newTool()
  await goPro(account.id)
  await bags.create(account.id, null, "Work")
  const desk = await addMachine(account.id, { name: "desk" })
  // A machine that signed out comes back to its bag.
  await machines.signOut(account.id, desk.machineId)

  const refused = { status: "followed", machines: ["desk", "laptop"] }
  expect(await bags.remove(account.id, tool.bagId)).toEqual(refused)
  expect(await namesOf(account.id)).toEqual(["Personal", "Work"])
})

test("on Free a second bag is refused, and one over the plan can be deleted", async () => {
  const { id } = await newAccount()
  await expect(bags.create(id, null, "Work")).rejects.toMatchObject({
    code: "forbidden_plan",
  })
  await goPro(id)
  const work = await bags.create(id, null, "Work")
  await endPro(id)
  expect(await bags.list(id)).toMatchObject([
    { name: "Personal", readOnly: false },
    { name: "Work", readOnly: true },
  ])
  await bags.rename(id, work.id, "Old work")
  expect(await bags.remove(id, work.id)).toMatchObject({ name: "Old work" })
})

test("without the personal bag, a new machine follows the oldest one", async () => {
  const { id } = await newAccount()
  await goPro(id)
  const [personal] = await bags.list(id)
  const work = await bags.create(id, null, "Work")
  await bags.remove(id, personal?.id ?? "")
  await endPro(id)

  const { bagId } = await addMachine(id)
  expect(bagId).toBe(work.id)
  expect(await bags.list(id)).toMatchObject([{ name: "Work", readOnly: false }])
})

test("a bag that is deleted is no longer public", async () => {
  const { id } = await newAccount()
  await goPro(id)
  const work = await bags.create(id, null, "Work")
  const handle = `ada-${randomUUID().slice(0, 8)}`
  await profile.save(id, { handle, bagId: work.id })
  await bags.remove(id, work.id)
  expect(await profile.get(id)).toEqual({ handle, bagId: null })
})

test("nobody renames or deletes the bag of another account", async () => {
  const [ada, bob] = [await newAccount(), await newAccount()]
  await goPro(ada.id)
  const work = await bags.create(ada.id, null, "Work")
  const refusal = { code: "not_found" }
  await expect(bags.rename(bob.id, work.id, "Mine")).rejects.toMatchObject(
    refusal
  )
  await expect(bags.remove(bob.id, work.id)).rejects.toMatchObject(refusal)
  expect(await namesOf(ada.id)).toEqual(["Personal", "Work"])
  expect(
    await db.select().from(machine).where(eq(machine.accountId, bob.id))
  ).toEqual([])
})
