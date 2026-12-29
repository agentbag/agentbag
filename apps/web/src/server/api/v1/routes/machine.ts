import {
  BAG_PARTS,
  LogoutRequest,
  MeRequest,
  MeResponse,
  UpdateMachineRequest,
  UpdateMachineResponse,
  UpdateSkillUpdatesRequest,
  UpdateSkillUpdatesResponse,
} from "@agentbag/contract"
import { createRoute } from "@hono/zod-openapi"
import { limitsOf, planFor } from "../../../services/entitlements"
import * as machines from "../../../services/machines"
import * as skillUpdates from "../../../services/skillUpdates"
import {
  bearer,
  createRouter,
  errors,
  json,
  type SignedIn,
  smallBody,
} from "../router"

const meRoute = createRoute({
  method: "get",
  path: "/me",
  operationId: "getMe",
  summary: "The account, its limits and this machine",
  middleware: [bearer] as const,
  request: { query: MeRequest },
  responses: {
    200: { description: "Who is signed in", ...json(MeResponse) },
    ...errors(400, 401),
  },
})

const updateRoute = createRoute({
  method: "patch",
  path: "/machine",
  operationId: "updateMachine",
  summary: "Change what is known about this machine, or what it syncs",
  middleware: [bearer, smallBody] as const,
  request: { body: { ...json(UpdateMachineRequest), required: true } },
  responses: {
    200: { description: "The machine", ...json(UpdateMachineResponse) },
    ...errors(400, 401, 404),
  },
})

const skillUpdatesRoute = createRoute({
  method: "patch",
  path: "/skill-updates",
  operationId: "updateSkillUpdates",
  summary: "Change the account's setting for skill updates",
  middleware: [bearer, smallBody] as const,
  request: { body: { ...json(UpdateSkillUpdatesRequest), required: true } },
  responses: {
    200: { description: "The setting", ...json(UpdateSkillUpdatesResponse) },
    ...errors(400, 401, 403),
  },
})

const logoutRoute = createRoute({
  method: "post",
  path: "/logout",
  operationId: "logout",
  summary: "End this machine's token",
  middleware: [bearer, smallBody] as const,
  request: { body: json(LogoutRequest) },
  responses: {
    204: { description: "The credential no longer works" },
    ...errors(400, 401),
  },
})

/** What a tool may choose about here. A later one knows more than that. */
const parts = [...BAG_PARTS]

export const machineRoutes = createRouter<SignedIn>()
  .openapi(meRoute, async (c) => {
    const { accountId, machineId, readOnly } = c.var.machine
    const { email, id, name, bagId, agentsOff, partsOff } = await machines.get(
      accountId,
      machineId
    )
    const plan = await planFor(accountId)
    return c.json(
      {
        account: { id: accountId, email },
        // See `MeResponse`.
        plan: plan === "max" ? "pro" : plan,
        limits: limitsOf(plan),
        machine: { id, name, bagId, readOnly, agentsOff, partsOff, parts },
        skillUpdates: await skillUpdates.read(accountId),
      },
      200
    )
  })
  .openapi(updateRoute, async (c) => {
    const { id, name, bagId, readOnly, agentsOff, partsOff } =
      await machines.update(c.var.machine, c.req.valid("json"))
    return c.json(
      { id, name, bagId, readOnly, agentsOff, partsOff, parts },
      200
    )
  })
  .openapi(skillUpdatesRoute, async (c) => {
    const { accountId } = c.var.machine
    return c.json(await skillUpdates.set(accountId, c.req.valid("json")), 200)
  })
  .openapi(logoutRoute, async (c) => {
    const { accountId, machineId } = c.var.machine
    await machines.signOut(accountId, machineId)
    return c.body(null, 204)
  })
