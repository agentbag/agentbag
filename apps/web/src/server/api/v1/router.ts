import { ApiError } from "@agentbag/contract"
import { OpenAPIHono } from "@hono/zod-openapi"
import type { Env } from "hono"
import { bodyLimit } from "hono/body-limit"
import { createMiddleware } from "hono/factory"
import { HTTPException } from "hono/http-exception"
import type { z } from "zod"
import { clientNetwork } from "../../client-address"
import { authenticate, type MachineIdentity } from "../../services/machines"
import { limit, rateLimited } from "../../services/rateLimits"
import { failure, invalidRequest } from "./errors"

/** A group of routes that answers a wrong request in the error envelope. */
export function createRouter<E extends Env = Env>() {
  return new OpenAPIHono<E>({
    defaultHook: (result, c) => {
      if (!result.success) return invalidRequest(c, result.error)
    },
  })
}

/** What `bearer` leaves for the routes behind it. */
export type SignedIn = { Variables: { machine: MachineIdentity } }

async function count(key: string, max: number, windowSeconds: number) {
  const { allowed, retryAfter } = await limit(key, max, windowSeconds)
  if (!allowed) throw rateLimited(retryAfter)
}

/** Lets a request in only with the credential of a machine, and counts it. */
const signedIn = (name: string, maxPerMinute: number) =>
  createMiddleware<SignedIn>(async (c, next) => {
    const header = c.req.header("Authorization") ?? ""
    const token = /^Bearer +([\w-]+)$/i.exec(header)?.[1]
    const machine = token ? await authenticate(token) : null
    if (!machine) {
      return failure(c, "unauthorized", "This machine is not signed in")
    }
    await count(`${name}:${machine.machineId}`, maxPerMinute, 60)
    c.set("machine", machine)
    await next()
  })

export const bearer = signedIn("machine", 600)
/** A first push uploads every file of a bag in a request of its own. */
export const uploadBearer = signedIn("machine-uploads", 2000)

/** Counts the requests of one client address to the routes of this name. */
export function limitAddress(name: string, max: number, windowSeconds: number) {
  return createMiddleware(async (c, next) => {
    const key = `${name}:${clientNetwork(c.req.raw.headers)}`
    await count(key, max, windowSeconds)
    await next()
  })
}

export const largestBody = (maxSize: number) =>
  bodyLimit({
    maxSize,
    onError: () => {
      throw new HTTPException(413, { message: "The request is too large" })
    },
  })

/** For routes whose requests are a few short fields. */
export const smallBody = largestBody(16 * 1024)

export function json<T extends z.ZodType>(schema: T) {
  return { content: { "application/json": { schema } } }
}

export function errors<Status extends number>(...statuses: Status[]) {
  const answer = { description: "Refused", ...json(ApiError) }
  return Object.fromEntries(
    statuses.map((status) => [status, answer])
  ) as Record<Status, typeof answer>
}
