import {
  BAG_SEQ_HEADER,
  BAG_VERSION_ID_HEADER,
  BagHeadRequest,
  BagHeadResponse,
  BagParams,
  BlobParams,
  CreateBagRequest,
  CreateBagResponse,
  DEFAULT_LIMITS,
  FetchBlobsRequest,
  FetchBlobsResponse,
  ListBagsRequest,
  ListBagsResponse,
  MissingBlobsRequest,
  MissingBlobsResponse,
  ResolvedBagRequest,
  ResolvedBagResponse,
} from "@agentbag/contract"
import { createRoute } from "@hono/zod-openapi"
import { readBody } from "../../../read-body"
import * as bags from "../../../services/bags"
import * as blobs from "../../../services/blobs"
import { tooLarge } from "../../../services/versions"
import {
  bearer,
  createRouter,
  errors,
  json,
  largestBody,
  type SignedIn,
  smallBody,
  uploadBearer,
} from "../router"

const listRoute = createRoute({
  method: "get",
  path: "/bags",
  operationId: "listBags",
  summary: "List the account's bags",
  middleware: [bearer] as const,
  request: { query: ListBagsRequest },
  responses: {
    200: { description: "The account's bags", ...json(ListBagsResponse) },
    ...errors(400, 401, 429),
  },
})

const createBagRoute = createRoute({
  method: "post",
  path: "/bags",
  operationId: "createBag",
  summary: "Make a new, empty bag",
  middleware: [bearer, smallBody] as const,
  request: { body: { ...json(CreateBagRequest), required: true } },
  responses: {
    201: { description: "The new bag", ...json(CreateBagResponse) },
    ...errors(400, 401, 403, 429),
  },
})

const headRoute = createRoute({
  method: "get",
  path: "/bags/{id}/head",
  operationId: "getBagHead",
  summary: "The newest version of a bag, without its files",
  description:
    "Answers 304 while the files are those of the tag in If-None-Match.",
  middleware: [bearer] as const,
  request: { params: BagParams, query: BagHeadRequest },
  responses: {
    200: { description: "The newest version", ...json(BagHeadResponse) },
    304: { description: "The files are those of the tag in If-None-Match" },
    ...errors(400, 401, 404, 429),
  },
})

const resolvedRoute = createRoute({
  method: "get",
  path: "/bags/{id}/resolved",
  operationId: "getResolvedBag",
  summary: "Every file a machine receives, by path and hash",
  middleware: [bearer] as const,
  request: { params: BagParams, query: ResolvedBagRequest },
  responses: {
    200: { description: "What to install", ...json(ResolvedBagResponse) },
    ...errors(400, 401, 404, 429),
  },
})

const missingRoute = createRoute({
  method: "post",
  path: "/bags/{id}/blobs/missing",
  operationId: "findMissingBlobs",
  summary: "Which contents the bag does not have yet",
  middleware: [bearer, largestBody(64 * 1024)] as const,
  request: {
    params: BagParams,
    body: { ...json(MissingBlobsRequest), required: true },
  },
  responses: {
    200: { description: "Those to upload", ...json(MissingBlobsResponse) },
    ...errors(400, 401, 404, 429),
  },
})

const putRoute = createRoute({
  method: "put",
  path: "/bags/{id}/blobs/{sha256}",
  operationId: "putBlob",
  summary: "Upload the content of one file, addressed by its SHA-256",
  middleware: [uploadBearer] as const,
  request: {
    params: BlobParams,
    body: {
      required: true,
      content: {
        "application/octet-stream": {
          schema: { type: "string", format: "binary" },
        },
      },
    },
  },
  responses: {
    204: { description: "The content is stored" },
    ...errors(400, 401, 403, 404, 413, 422, 429),
  },
})

const fetchRoute = createRoute({
  method: "post",
  path: "/bags/{id}/blobs/fetch",
  operationId: "fetchBlobs",
  summary: "Download contents by their SHA-256",
  middleware: [bearer, smallBody] as const,
  request: {
    params: BagParams,
    body: { ...json(FetchBlobsRequest), required: true },
  },
  responses: {
    200: { description: "The contents", ...json(FetchBlobsResponse) },
    ...errors(400, 401, 404, 429),
  },
})

/** Whether an `If-None-Match` header names a tag, also in its weak form. */
function names(header: string | undefined, tag: string) {
  const tags = (header ?? "").split(",").map((each) => each.trim())
  return tags.includes(`"${tag}"`) || tags.includes(`W/"${tag}"`)
}

/** The newest version with its files, and whether it follows the machine's. */
async function resolve(accountId: string, bagId: string, base: bags.Base) {
  const resolved = await bags.resolve(accountId, bagId)
  if (base.baseSeq === undefined) return resolved
  const { seq } = resolved
  const isBaseKnown = await bags.isBaseKnown(accountId, bagId, seq, base)
  return { ...resolved, isBaseKnown }
}

export const bagRoutes = createRouter<SignedIn>()
  .openapi(listRoute, async (c) => {
    return c.json({ bags: await bags.list(c.var.machine.accountId) }, 200)
  })
  .openapi(createBagRoute, async (c) => {
    const { accountId, machineId } = c.var.machine
    const { name } = c.req.valid("json")
    return c.json(await bags.create(accountId, machineId, name), 201)
  })
  .openapi(headRoute, async (c) => {
    const { accountId } = c.var.machine
    const { own, packs, files, skipped, ...head } = await resolve(
      accountId,
      c.req.valid("param").id,
      c.req.valid("query")
    )
    const { seq, resolvedTag, versionId } = head
    c.header("ETag", `"${resolvedTag}"`)
    // The files can be the same in a newer version, which is the base of the
    // machine's next push. A 304 has no body to say so.
    c.header(BAG_SEQ_HEADER, String(seq))
    if (versionId) c.header(BAG_VERSION_ID_HEADER, versionId)
    if (names(c.req.header("If-None-Match"), resolvedTag)) {
      return c.body(null, 304)
    }
    return c.json(head, 200)
  })
  .openapi(resolvedRoute, async (c) => {
    const { accountId } = c.var.machine
    const { id } = c.req.valid("param")
    return c.json(await resolve(accountId, id, c.req.valid("query")), 200)
  })
  .openapi(missingRoute, async (c) => {
    const missing = await blobs.missing(
      c.var.machine.accountId,
      c.req.valid("param").id,
      c.req.valid("json").sha256
    )
    return c.json({ missing }, 200)
  })
  .openapi(putRoute, async (c) => {
    const { id, sha256 } = c.req.valid("param")
    const bytes = await readBody(c.req.raw.body, DEFAULT_LIMITS.maxFileBytes)
    if (!bytes) throw tooLarge()
    await blobs.store(c.var.machine, id, sha256, bytes)
    return c.body(null, 204)
  })
  .openapi(fetchRoute, async (c) => {
    const answer = await blobs.read(
      c.var.machine.accountId,
      c.req.valid("param").id,
      c.req.valid("json").sha256
    )
    return c.json(answer, 200)
  })
