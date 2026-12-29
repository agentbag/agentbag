import { randomUUID } from "node:crypto"
import { inspect } from "node:util"
import { eq } from "drizzle-orm"
import { afterAll, expect, test } from "vitest"
import { addMachine, newAccount } from "../testing"
import { client, db } from "./index"
import { bag, bagVersion, machine, passkey, profile, session } from "./schema"

afterAll(() => client.end())

function passkeyOf(userId: string, credentialID: string) {
  return {
    userId,
    credentialID,
    publicKey: "key",
    counter: 0,
    deviceType: "singleDevice",
    backedUp: false,
  }
}

test("one passkey belongs to one account", async () => {
  const [ada, bob] = [await newAccount(), await newAccount()]
  const credentialID = randomUUID()
  await db.insert(passkey).values(passkeyOf(ada.id, credentialID))
  await expect(
    db.insert(passkey).values(passkeyOf(bob.id, credentialID))
  ).rejects.toMatchObject({ code: "23505" })
})

test("a profile shows only a bag of its own account, and outlives it", async () => {
  const [ada, bob] = [await newAccount(), await newAccount()]
  const [own] = await db
    .insert(bag)
    .values({ accountId: ada.id, name: "public", slug: "public" })
    .returning({ id: bag.id })
  const publish = (accountId: string) =>
    db.insert(profile).values({
      accountId,
      handle: randomUUID(),
      publicBagId: own?.id,
    })
  await expect(publish(bob.id)).rejects.toMatchObject({ code: "23503" })
  await publish(ada.id)

  await db.delete(bag).where(eq(bag.id, own?.id ?? ""))

  expect(
    await db.select().from(profile).where(eq(profile.accountId, ada.id))
  ).toMatchObject([{ publicBagId: null }])
})

test("a version names only a machine of its own account, and outlives it", async () => {
  const [ada, bob] = [await newAccount(), await newAccount()]
  const own = await addMachine(ada.id)
  const other = await addMachine(bob.id)
  const add = (machineId: string) =>
    db.insert(bagVersion).values({
      accountId: ada.id,
      bagId: own.bagId,
      machineId,
      seq: 1,
      kind: "sync",
      tag: "tag",
      manifest: {},
      packs: [],
      conflicts: [],
    })
  await expect(add(other.machineId)).rejects.toMatchObject({ code: "23503" })
  await add(own.machineId)

  await db.delete(machine).where(eq(machine.id, own.machineId))

  expect(
    await db.select().from(bagVersion).where(eq(bagVersion.bagId, own.bagId))
  ).toMatchObject([{ accountId: ada.id, machineId: null }])
})

test("an error of the database carries no values", async () => {
  const { id } = await newAccount()
  const token = randomUUID()
  const values = { userId: id, token, expiresAt: new Date() }
  await db.insert(session).values(values)

  // PostgreSQL names the value in the detail of the first error and in the
  // message of the second.
  for (const failing of [
    db.insert(session).values(values),
    db
      .select()
      .from(session)
      .where(eq(session.userId, token.slice(1))),
  ]) {
    const error: unknown = await failing.then(
      () => null,
      (reason) => reason
    )
    expect(error).toBeInstanceOf(Error)
    const printed = inspect(error, { showHidden: true, depth: 10 })
    expect(printed).toContain('"session"')
    expect(printed).not.toContain(token.slice(1))
  }
})
