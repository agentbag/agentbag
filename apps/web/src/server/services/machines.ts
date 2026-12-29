import { timingSafeEqual } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import type { AgentReport, BagPart, PartReport } from "@agentbag/contract"
import { and, asc, count, desc, eq, inArray, isNotNull } from "drizzle-orm"
import { type Database, db, type Transaction } from "../db"
import { bag, deviceGrant, machine, user } from "../db/schema"
import { notifyBag } from "../live/notify"
import { lockAccount } from "./accounts"
import * as audit from "./audit"
import { ensurePersonalBag } from "./bags"
import { hashCredential, newCredential } from "./credentials"
import { limitsFor, readOnlyMachines } from "./entitlements"
import { ServiceError } from "./errors"

const shown = {
  id: machine.id,
  bagId: machine.bagId,
  name: machine.name,
  os: machine.os,
  agents: machine.agents,
  agentsOff: machine.agentsOff,
  agentReports: machine.agentReports,
  partsOff: machine.partsOff,
  partReports: machine.partReports,
  cliVersion: machine.cliVersion,
  lastSyncAt: machine.lastSyncAt,
  createdAt: machine.createdAt,
}

function owned(accountId: string, machineId: string) {
  return and(eq(machine.accountId, accountId), eq(machine.id, machineId))
}

/** Most recently used first, with the ones that signed out. */
export async function list(accountId: string) {
  const rows = await db
    .select({ ...shown, tokenHash: machine.tokenHash })
    .from(machine)
    .where(eq(machine.accountId, accountId))
    .orderBy(desc(machine.activeAt), desc(machine.id))
  const readOnly = await readOnlyMachines(accountId)
  return rows.map(({ tokenHash, ...row }) => ({
    ...row,
    signedIn: tokenHash !== null,
    readOnly: readOnly.has(row.id),
  }))
}

export async function get(accountId: string, machineId: string) {
  const [row] = await db
    .select({ ...shown, email: user.email })
    .from(machine)
    .innerJoin(user, eq(user.id, machine.accountId))
    .where(owned(accountId, machineId))
  if (!row) throw new ServiceError("unauthorized", "This machine was removed")
  return row
}

/**
 * Ends the machine's credential with it, and every sign-in of the same
 * installation that was approved and still waits for its credential. `false`
 * when there is none such.
 */
export async function remove(accountId: string, machineId: string) {
  const bagId = await db.transaction(async (tx) => {
    await lockAccount(accountId, tx)
    const [removed] = await tx
      .delete(machine)
      .where(owned(accountId, machineId))
      .returning({
        name: machine.name,
        installationId: machine.installationId,
        bagId: machine.bagId,
      })
    if (!removed) return null
    await tx
      .delete(deviceGrant)
      .where(
        and(
          eq(deviceGrant.accountId, accountId),
          eq(deviceGrant.installationId, removed.installationId),
          eq(deviceGrant.state, "approved")
        )
      )
    const details = { machine: removed.name }
    await audit.record(accountId, "machine_removed", { details }, tx)
    return removed.bagId
  })
  if (bagId) await notifyBag(bagId)
  return bagId !== null
}

/** `false` when there is none such. The name outlasts its next sign-ins. */
export async function rename(
  accountId: string,
  machineId: string,
  name: string
) {
  const bagId = await db.transaction(async (tx) => {
    const [known] = await tx
      .select({ name: machine.name, bagId: machine.bagId })
      .from(machine)
      .where(owned(accountId, machineId))
      .for("no key update")
    if (!known) return null
    await tx
      .update(machine)
      .set({ name, isNamedByUser: true })
      .where(owned(accountId, machineId))
    if (known.name !== name) {
      const details = { machine: name, before: known.name }
      await audit.record(accountId, "machine_renamed", { details }, tx)
    }
    return known.bagId
  })
  if (bagId) await notifyBag(bagId)
  return bagId !== null
}

/** The list of what is off on a machine, after a choice about one of them. */
function afterChoice(off: string[], name: string, on: boolean) {
  const others = off.filter((each) => each !== name)
  return on ? others : [...others, name]
}

/**
 * Says whether the bag goes into one of the agents that were found on a
 * machine. The machine follows at its next sync. `false` when there is no such
 * machine, or no such agent on it.
 */
export async function chooseAgent(
  accountId: string,
  machineId: string,
  choice: AgentChoice
) {
  const bagId = await db.transaction(async (tx) => {
    const [known] = await tx
      .select({
        agents: machine.agents,
        agentsOff: machine.agentsOff,
        bagId: machine.bagId,
      })
      .from(machine)
      .where(owned(accountId, machineId))
      .for("no key update")
    if (!known?.agents.includes(choice.agent)) return null
    await tx
      .update(machine)
      .set({
        agentsOff: afterChoice(known.agentsOff, choice.agent, choice.on),
      })
      .where(owned(accountId, machineId))
    return known.bagId
  })
  if (bagId) await notifyBag(bagId)
  return bagId !== null
}

/**
 * Says whether a machine syncs one part of the bag. It follows at its next
 * sync. `false` when there is no such machine.
 */
export async function choosePart(
  accountId: string,
  machineId: string,
  { part, on }: PartChoice
) {
  const bagId = await db.transaction(async (tx) => {
    const [known] = await tx
      .select({ partsOff: machine.partsOff, bagId: machine.bagId })
      .from(machine)
      .where(owned(accountId, machineId))
      .for("no key update")
    if (!known) return null
    await tx
      .update(machine)
      .set({ partsOff: afterChoice(known.partsOff, part, on) })
      .where(owned(accountId, machineId))
    return known.bagId
  })
  if (bagId) await notifyBag(bagId)
  return bagId !== null
}

/**
 * On a plan with a limit, makes these the machines that may write. All of the
 * plan's places are given out: with fewer names, one that was not named would
 * take the place that is left.
 */
export function chooseWritable(accountId: string, machineIds: string[]) {
  return db.transaction(async (tx) => {
    await lockAccount(accountId, tx)
    const { machines: limit } = await limitsFor(accountId, tx)
    // Locked, so that a sync that is on its way ends first: it would count as
    // the latest use of a machine.
    const signedIn = await tx
      .select({ id: machine.id, name: machine.name })
      .from(machine)
      .where(
        and(eq(machine.accountId, accountId), isNotNull(machine.tokenHash))
      )
      .orderBy(asc(machine.id))
      .for("no key update")
    const chosen = signedIn.filter(({ id }) => machineIds.includes(id))
    const isKnown = chosen.length === new Set(machineIds).size
    if (!isKnown) throw new ServiceError("not_found", "A machine is not there")
    if (limit === null || chosen.length !== Math.min(limit, signedIn.length)) {
      throw new ServiceError("validation", "Choose as many as the plan allows")
    }
    await tx
      .update(machine)
      .set({ activeAt: new Date() })
      .where(
        and(eq(machine.accountId, accountId), inArray(machine.id, machineIds))
      )
    const details = { machines: chosen.map(({ name }) => name).join(", ") }
    await audit.record(accountId, "machines_chosen", { details }, tx)
  })
}

/** Ends the credential and keeps the machine, for when it signs in again. */
export async function signOut(accountId: string, machineId: string) {
  await db
    .update(machine)
    .set({ tokenHash: null })
    .where(owned(accountId, machineId))
}

export async function authenticate(token: string) {
  const tokenHash = hashCredential(token)
  const [row] = await db
    .select({
      machineId: machine.id,
      accountId: machine.accountId,
      tokenHash: machine.tokenHash,
    })
    .from(machine)
    .where(eq(machine.tokenHash, tokenHash))
  if (!row?.tokenHash) return null
  if (!timingSafeEqual(Buffer.from(row.tokenHash), Buffer.from(tokenHash))) {
    return null
  }
  const { accountId, machineId } = row
  const readOnly = (await readOnlyMachines(accountId)).has(machineId)
  return { accountId, machineId, readOnly }
}

export type MachineDetails = {
  installationId: string
  name: string
  os: string
  agents: string[]
  cliVersion: string
}

/**
 * Gives a machine a new credential, returned this one time. The same
 * installation gets its old row back, and its old credential ends. Answers
 * `null` when the plan has no room for one more signed-in machine. After the
 * commit, tell the open pages with `notifyBag`.
 */
export async function signIn(
  accountId: string,
  details: MachineDetails,
  ipAddress: string | null,
  tx: Database
) {
  // Two machines signing in at once are counted one after the other.
  const owner = await lockAccount(accountId, tx)
  if (!owner) throw new Error("A machine signs in to an account that is gone")

  const [known] = await tx
    .select({
      id: machine.id,
      tokenHash: machine.tokenHash,
      name: machine.name,
      isNamedByUser: machine.isNamedByUser,
    })
    .from(machine)
    .where(
      and(
        eq(machine.accountId, accountId),
        eq(machine.installationId, details.installationId)
      )
    )
    .for("no key update")
  // A machine that still holds a credential has its place already.
  const takesPlace = !known?.tokenHash
  if (takesPlace) {
    const { machines: limit } = await limitsFor(accountId, tx)
    const [signedIn] = await tx
      .select({ total: count() })
      .from(machine)
      .where(
        and(eq(machine.accountId, accountId), isNotNull(machine.tokenHash))
      )
    if (limit !== null && (signedIn?.total ?? 0) >= limit) return null
  }

  const token = newCredential()
  const name = known?.isNamedByUser ? known.name : details.name
  const values = {
    ...details,
    name,
    tokenHash: hashCredential(token),
    ...(takesPlace && { activeAt: new Date() }),
  }
  const [row] = known
    ? await tx
        .update(machine)
        .set(values)
        .where(owned(accountId, known.id))
        .returning({ id: machine.id, bagId: machine.bagId })
    : await tx
        .insert(machine)
        .values({
          ...values,
          accountId,
          bagId: await ensurePersonalBag(accountId, tx),
        })
        .returning({ id: machine.id, bagId: machine.bagId })
  if (!row) throw new Error("The machine was not stored")

  const about = { details: { machine: name }, ipAddress }
  await audit.record(accountId, "machine_added", about, tx)
  const account = { id: accountId, email: owner.email }
  return { token, machineId: row.id, bagId: row.bagId, account }
}

export type MachineChanges = {
  name?: string
  agents?: string[]
  cliVersion?: string
  bagId?: string
  agentReports?: AgentReport[]
  agentChoice?: AgentChoice
  partReports?: PartReport[]
  partChoice?: PartChoice
}

export type AgentChoice = { agent: string; on: boolean }
export type PartChoice = { part: BagPart; on: boolean }

/** Takes what the machine says about itself, and notes that it synced. */
export async function update(
  { accountId, machineId }: Pick<MachineIdentity, "accountId" | "machineId">,
  { name, agentReports, agentChoice, partChoice, ...changes }: MachineChanges
) {
  const { hasNews, ...updated } = await db.transaction(async (tx) => {
    if (changes.bagId) await holdBag(accountId, changes.bagId, tx)
    const [known] = await tx
      .select({
        isNamedByUser: machine.isNamedByUser,
        agents: machine.agents,
        agentsOff: machine.agentsOff,
        agentReports: machine.agentReports,
        partsOff: machine.partsOff,
        partReports: machine.partReports,
      })
      .from(machine)
      .where(owned(accountId, machineId))
      .for("no key update")
    if (!known)
      throw new ServiceError("unauthorized", "This machine was removed")
    const agents = changes.agents ?? known.agents
    if (agentChoice && !agents.includes(agentChoice.agent)) {
      throw new ServiceError("validation", "This agent is not on the machine")
    }
    // Under the lock: the user may just have chosen which machines may write.
    const readOnly = (await readOnlyMachines(accountId, tx)).has(machineId)
    const now = new Date()
    const [row] = await tx
      .update(machine)
      .set({
        ...changes,
        ...(!known.isNamedByUser && { name }),
        ...(agentReports && { agentReports: checked(agentReports, now) }),
        ...(agentChoice && {
          agentsOff: afterChoice(
            known.agentsOff,
            agentChoice.agent,
            agentChoice.on
          ),
        }),
        ...(partChoice && {
          partsOff: afterChoice(known.partsOff, partChoice.part, partChoice.on),
        }),
        lastSyncAt: now,
        ...(!readOnly && { activeAt: now }),
      })
      .where(owned(accountId, machineId))
      .returning(shown)
    if (!row) throw new ServiceError("unauthorized", "This machine was removed")
    // A plain sync is no news for the open pages.
    const hasNews = !isDeepStrictEqual(shownOf(known), shownOf(row))
    return { ...row, readOnly, hasNews }
  })
  if (hasNews) await notifyBag(updated.bagId)
  return updated
}

type OnScreen = Pick<
  typeof machine.$inferSelect,
  "agents" | "agentsOff" | "agentReports" | "partsOff" | "partReports"
>

const shownOf = (row: OnScreen) => [
  row.agents,
  row.agentsOff,
  row.agentReports,
  row.partsOff,
  row.partReports,
]

/** Each agent once, and nothing written later than now. */
function checked(reports: AgentReport[], now: Date): AgentReport[] {
  const byAgent = new Map(reports.map((report) => [report.agent, report]))
  return [...byAgent.values()].map((report) =>
    report.writtenAt && Date.parse(report.writtenAt) > now.getTime()
      ? { ...report, writtenAt: now.toISOString() }
      : report
  )
}

/** Keeps a bag from being deleted before the transaction ends, or refuses. */
async function holdBag(accountId: string, bagId: string, tx: Transaction) {
  const [row] = await tx
    .select({ id: bag.id })
    .from(bag)
    .where(and(eq(bag.accountId, accountId), eq(bag.id, bagId)))
    .for("key share")
  if (!row) throw new ServiceError("not_found", "There is no such bag")
}

/**
 * For a change that a machine makes: checks inside the caller's transaction
 * that the machine is still signed in and may write. The machine's row stays
 * locked, so it is not removed or signed out before the transaction ends.
 */
export async function assertWritable(
  tx: Transaction,
  accountId: string,
  machineId: string
) {
  const [row] = await tx
    .select({ tokenHash: machine.tokenHash })
    .from(machine)
    .where(owned(accountId, machineId))
    .for("no key update")
  if (!row?.tokenHash) {
    throw new ServiceError("unauthorized", "This machine is not signed in")
  }
  if ((await readOnlyMachines(accountId, tx)).has(machineId)) {
    throw new ServiceError(
      "forbidden_plan",
      "Your plan has no room for this machine, so it is read-only"
    )
  }
}

/** Notes that a machine changed a bag. Call `assertWritable` before it. */
export async function markActive(
  tx: Transaction,
  accountId: string,
  machineId: string
) {
  await tx
    .update(machine)
    .set({ activeAt: new Date() })
    .where(owned(accountId, machineId))
}

/** Who a request with a machine's credential comes from. */
export type MachineIdentity = {
  accountId: string
  machineId: string
  readOnly: boolean
}
