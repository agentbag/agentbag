import { BAG_PARTS, ItemName, PLAN_LIMITS } from "@agentbag/contract"
import { createServerFn } from "@tanstack/react-start"
import { z } from "zod"
import { MachineName } from "@/lib/names"
import * as bags from "../services/bags"
import { planFor } from "../services/entitlements"
import { ServiceError } from "../services/errors"
import { agentsOf } from "../services/machineAgents"
import { partsOf } from "../services/machineParts"
import * as machines from "../services/machines"
import { hideFaults } from "./faults"
import { signedInAccount } from "./signed-in"

const MachineId = z.uuid()

/** The machines, the bags they follow, and how many of them may write. */
export const machineScreen = createServerFn().handler(
  hideFaults(async () => {
    const accountId = await signedInAccount()
    const [installed, owned, plan] = await Promise.all([
      machines.list(accountId),
      bags.list(accountId),
      planFor(accountId),
    ])
    const nameOf = new Map(owned.map(({ id, name }) => [id, name]))
    return {
      limit: PLAN_LIMITS[plan].machines,
      machines: installed.map((machine) => ({
        id: machine.id,
        name: machine.name,
        os: machine.os,
        cliVersion: machine.cliVersion,
        lastSyncAt: machine.lastSyncAt,
        signedIn: machine.signedIn,
        readOnly: machine.readOnly,
        agents: agentsOf(machine),
        /** Its tool is from before the choice of agents, and ignores it. */
        isOldTool: machine.lastSyncAt !== null && !machine.agentReports,
        parts: partsOf(machine),
        /** The same for the choice of what it syncs. */
        ignoresParts: machine.lastSyncAt !== null && !machine.partReports,
        bag: nameOf.get(machine.bagId) ?? null,
      })),
    }
  })
)

export type MachineScreen = Awaited<ReturnType<typeof machineScreen>>

/** `false` when the machine is gone already. */
export const renameMachine = createServerFn({ method: "POST" })
  .validator(z.strictObject({ id: MachineId, name: MachineName }))
  .handler(
    hideFaults(async ({ data }) =>
      machines.rename(await signedInAccount(), data.id, data.name)
    )
  )

/** Ends the machine's credential at once. `false` when it is gone already. */
export const removeMachine = createServerFn({ method: "POST" })
  .validator(z.strictObject({ id: MachineId }))
  .handler(
    hideFaults(async ({ data }) =>
      machines.remove(await signedInAccount(), data.id)
    )
  )

/** `false` when the machines or the plan are no longer as the page shows. */
export const chooseMachines = createServerFn({ method: "POST" })
  .validator(z.strictObject({ ids: z.array(MachineId).min(1).max(20) }))
  .handler(
    hideFaults(async ({ data }) => {
      try {
        await machines.chooseWritable(await signedInAccount(), data.ids)
        return true
      } catch (error) {
        if (error instanceof ServiceError) return false
        throw error
      }
    })
  )

/** `false` when the machine is gone, or the agent is not on it. */
export const chooseAgent = createServerFn({ method: "POST" })
  .validator(
    z.strictObject({ id: MachineId, agent: ItemName, on: z.boolean() })
  )
  .handler(
    hideFaults(async ({ data: { id, ...choice } }) =>
      machines.chooseAgent(await signedInAccount(), id, choice)
    )
  )

/** `false` when the machine is gone. */
export const choosePart = createServerFn({ method: "POST" })
  .validator(
    z.strictObject({ id: MachineId, part: z.enum(BAG_PARTS), on: z.boolean() })
  )
  .handler(
    hideFaults(async ({ data: { id, ...choice } }) =>
      machines.choosePart(await signedInAccount(), id, choice)
    )
  )
