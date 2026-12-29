import {
  BagParams,
  ListVersionsRequest,
  ListVersionsResponse,
  PushVersionRequest,
  PushVersionResponse,
  RestoreVersionRequest,
  RestoreVersionResponse,
  VersionParams,
} from "@agentbag/contract"
import { createRoute } from "@hono/zod-openapi"
import * as versions from "../../../services/versions"
import {
  bearer,
  createRouter,
  errors,
  json,
  largestBody,
  type SignedIn,
  smallBody,
} from "../router"

/** The most changes of one push, each with the longest path. */
const LARGEST_PUSH = 8 * 1024 * 1024

const listRoute = createRoute({
  method: "get",
  path: "/bags/{id}/versions",
  operationId: "listVersions",
  summary: "The history of a bag, newest first",
  middleware: [bearer] as const,
  request: { params: BagParams, query: ListVersionsRequest },
  responses: {
    200: { description: "Newest first", ...json(ListVersionsResponse) },
    ...errors(400, 401, 404, 429),
  },
})

const pushRoute = createRoute({
  method: "post",
  path: "/bags/{id}/versions",
  operationId: "pushVersion",
  summary: "Change files of a bag, as a new version",
  middleware: [bearer, largestBody(LARGEST_PUSH)] as const,
  request: {
    params: BagParams,
    body: { ...json(PushVersionRequest), required: true },
  },
  responses: {
    200: { description: "The head after it", ...json(PushVersionResponse) },
    ...errors(400, 401, 403, 404, 409, 413, 429),
  },
})

const restoreRoute = createRoute({
  method: "post",
  path: "/bags/{id}/versions/{seq}/restore",
  operationId: "restoreVersion",
  summary: "Go back to an earlier version, for one file or all",
  middleware: [bearer, smallBody] as const,
  request: {
    params: VersionParams,
    body: { ...json(RestoreVersionRequest), required: true },
  },
  responses: {
    200: { description: "The new version", ...json(RestoreVersionResponse) },
    ...errors(400, 401, 403, 404, 409, 413, 429),
  },
})

export const versionRoutes = createRouter<SignedIn>()
  .openapi(listRoute, async (c) => {
    const rows = await versions.list(
      c.var.machine.accountId,
      c.req.valid("param").id,
      c.req.valid("query")
    )
    const listed = rows.map(({ createdAt, ...row }) => ({
      ...row,
      createdAt: createdAt.toISOString(),
    }))
    return c.json({ versions: listed }, 200)
  })
  .openapi(pushRoute, async (c) => {
    const { id } = c.req.valid("param")
    const answer = await versions.push(c.var.machine, id, c.req.valid("json"))
    return c.json(answer, 200)
  })
  .openapi(restoreRoute, async (c) => {
    const { id, seq } = c.req.valid("param")
    const answer = await versions.restore(
      c.var.machine,
      id,
      seq,
      c.req.valid("json")
    )
    return c.json({ seq: answer.seq, tag: answer.tag }, 200)
  })
