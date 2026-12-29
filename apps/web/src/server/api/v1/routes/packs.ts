import {
  AddPackRequest,
  AddPackResponse,
  BagPackParams,
  BagParams,
  ListPacksRequest,
  ListPacksResponse,
  RemovePackRequest,
  RemovePackResponse,
} from "@agentbag/contract"
import { createRoute } from "@hono/zod-openapi"
import { catalogue } from "../../../services/packs"
import * as versions from "../../../services/versions"
import {
  bearer,
  createRouter,
  errors,
  json,
  type SignedIn,
  smallBody,
} from "../router"

const listRoute = createRoute({
  method: "get",
  path: "/packs",
  operationId: "listPacks",
  summary: "List the packs",
  middleware: [bearer] as const,
  request: { query: ListPacksRequest },
  responses: {
    200: { description: "The catalogue", ...json(ListPacksResponse) },
    ...errors(400, 401, 429),
  },
})

const addRoute = createRoute({
  method: "post",
  path: "/bags/{id}/packs",
  operationId: "addPack",
  summary: "Add a pack to a bag",
  middleware: [bearer, smallBody] as const,
  request: {
    params: BagParams,
    body: { ...json(AddPackRequest), required: true },
  },
  responses: {
    200: { description: "The head after it", ...json(AddPackResponse) },
    ...errors(400, 401, 403, 404, 413, 429),
  },
})

const removeRoute = createRoute({
  method: "delete",
  path: "/bags/{id}/packs/{slug}",
  operationId: "removePack",
  summary: "Take a pack out of a bag",
  middleware: [bearer] as const,
  request: { params: BagPackParams, query: RemovePackRequest },
  responses: {
    200: { description: "The new version", ...json(RemovePackResponse) },
    ...errors(400, 401, 403, 404, 429),
  },
})

export const packRoutes = createRouter<SignedIn>()
  .openapi(listRoute, async (c) => {
    return c.json({ packs: await catalogue(c.var.machine.accountId) }, 200)
  })
  .openapi(addRoute, async (c) => {
    const { id } = c.req.valid("param")
    const { seq, tag } = await versions.addPack(
      c.var.machine,
      id,
      c.req.valid("json")
    )
    return c.json({ seq, tag }, 200)
  })
  .openapi(removeRoute, async (c) => {
    const { id, slug } = c.req.valid("param")
    const { seq, tag } = await versions.removePack(
      c.var.machine,
      id,
      slug,
      c.req.valid("query")
    )
    return c.json({ seq, tag }, 200)
  })
