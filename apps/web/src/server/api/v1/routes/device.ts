import {
  DeviceCodeRequest,
  DeviceCodeResponse,
  DeviceTokenRequest,
  DeviceTokenResponse,
} from "@agentbag/contract"
import { createRoute } from "@hono/zod-openapi"
import { clientAddress } from "../../../client-address"
import * as deviceGrants from "../../../services/deviceGrants"
import { settings } from "../../../settings"
import { createRouter, errors, json, limitAddress, smallBody } from "../router"

const startRoute = createRoute({
  method: "post",
  path: "/device/code",
  operationId: "startDeviceSignIn",
  summary: "Start signing a machine in",
  security: [],
  middleware: [limitAddress("device-code", 10, 10 * 60), smallBody] as const,
  request: { body: { ...json(DeviceCodeRequest), required: true } },
  responses: {
    200: { description: "The codes", ...json(DeviceCodeResponse) },
    ...errors(400, 429),
  },
})

const tokenRoute = createRoute({
  method: "post",
  path: "/device/token",
  operationId: "pollDeviceSignIn",
  summary: "Ask whether the sign-in was approved, and get the token once",
  security: [],
  middleware: [limitAddress("device-token", 60, 60), smallBody] as const,
  request: { body: { ...json(DeviceTokenRequest), required: true } },
  responses: {
    200: { description: "The credential", ...json(DeviceTokenResponse) },
    ...errors(400, 403, 429),
  },
})

export const deviceRoutes = createRouter()
  .openapi(startRoute, async (c) => {
    const { installationId, machine } = c.req.valid("json")
    const grant = await deviceGrants.start(
      { installationId, ...machine },
      clientAddress(c.req.raw.headers)
    )
    const verificationUri = `${settings.origin}/device`
    return c.json(
      {
        ...grant,
        verificationUri,
        verificationUriComplete: `${verificationUri}?code=${grant.userCode}`,
      },
      200
    )
  })
  .openapi(tokenRoute, async (c) => {
    const { deviceCode } = c.req.valid("json")
    return c.json(await deviceGrants.poll(deviceCode), 200)
  })
