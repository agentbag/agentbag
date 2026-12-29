import {
  AddPackRequest,
  AddPackResponse,
  ApiError,
  BAG_SEQ_HEADER,
  BAG_VERSION_ID_HEADER,
  BagHeadResponse,
  CLIENT_VERSION_HEADER,
  CreateBagRequest,
  CreateBagResponse,
  DeviceCodeRequest,
  DeviceCodeResponse,
  DeviceTokenRequest,
  DeviceTokenResponse,
  FetchBlobsRequest,
  FetchBlobsResponse,
  LATEST_CLIENT_VERSION_HEADER,
  ListBagsResponse,
  ListPacksResponse,
  ListVersionsRequest,
  ListVersionsResponse,
  LogoutRequest,
  MeResponse,
  MissingBlobsRequest,
  MissingBlobsResponse,
  PushVersionRequest,
  PushVersionResponse,
  RemovePackRequest,
  RemovePackResponse,
  ResolvedBagResponse,
  RestoreVersionRequest,
  RestoreVersionResponse,
  UpdateMachineRequest,
  UpdateMachineResponse,
  UpdateSkillUpdatesRequest,
  UpdateSkillUpdatesResponse,
} from "@agentbag/contract"
import { z } from "zod"
import type { Io } from "./io.ts"

/** The server answered with an error. `code` may be one we do not know. */
export class ApiFailure extends Error {
  readonly status: number
  readonly code: string
  readonly details: unknown
  /** Seconds until it may work again, when the server says so. */
  readonly retryAfter: number | null
  constructor(
    status: number,
    code: string,
    message: string,
    details?: unknown,
    retryAfter: number | null = null
  ) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
    this.retryAfter = retryAfter
  }
}

/** There was no usable answer. */
export class NetworkFailure extends Error {}

type Call<Schema extends z.ZodType> = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
  path: string
  response: Schema
  json?: unknown
  bytes?: Uint8Array
  query?: Record<string, string | number | undefined>
  headers?: Record<string, string>
  /** What a 304 stands for, which has no body. */
  notModified?: (headers: Headers) => unknown
}

const ATTEMPTS = 3
const TIMEOUT_MS = 30_000
/** An upload or a download may take long on a slow line. */
const TRANSFER_TIMEOUT_MS = 120_000

const NoAnswer = z.unknown().transform((): undefined => undefined)

const Head = BagHeadResponse.pick({
  resolvedTag: true,
  versionId: true,
  isBaseKnown: true,
}).extend({
  /** `null` when an older server does not say it with a 304. */
  seq: BagHeadResponse.shape.seq.nullable(),
})

/** A version that this machine has. `id` is `null` when nobody said it. */
export type Base = { seq: number; id: string | null }

/**
 * `/api/v1`. A request is checked before it is sent, an answer is read
 * tolerantly. Every request may be sent twice: what changes a bag carries a
 * change id.
 */
export class Client {
  readonly origin: string
  /** The newest tool version, once the server has named one. */
  latestVersion: string | null = null
  /** This machine sends nothing on its plan, as `me` said last. */
  isReadOnly = false
  readonly #io: Io
  readonly #token: string | undefined

  constructor(io: Io, origin: string, token?: string) {
    this.#io = io
    this.origin = origin
    this.#token = token
  }

  startDevice = (body: z.input<typeof DeviceCodeRequest>) =>
    this.#call({
      method: "POST",
      path: "/device/code",
      json: DeviceCodeRequest.parse(body),
      response: DeviceCodeResponse,
    })

  pollDevice = (body: z.input<typeof DeviceTokenRequest>) =>
    this.#call({
      method: "POST",
      path: "/device/token",
      json: DeviceTokenRequest.parse(body),
      response: DeviceTokenResponse,
    })

  logout = () =>
    this.#call({
      method: "POST",
      path: "/logout",
      json: LogoutRequest.parse({}),
      response: NoAnswer,
    })

  me = async () => {
    const response = MeResponse
    const me = await this.#call({ method: "GET", path: "/me", response })
    this.isReadOnly = me.machine.readOnly
    return me
  }

  updateMachine = (body: z.input<typeof UpdateMachineRequest>) =>
    this.#call({
      method: "PATCH",
      path: "/machine",
      json: UpdateMachineRequest.parse(body),
      response: UpdateMachineResponse,
    })

  updateSkillUpdates = (body: z.input<typeof UpdateSkillUpdatesRequest>) =>
    this.#call({
      method: "PATCH",
      path: "/skill-updates",
      json: UpdateSkillUpdatesRequest.parse(body),
      response: UpdateSkillUpdatesResponse,
    })

  listBags = () =>
    this.#call({ method: "GET", path: "/bags", response: ListBagsResponse })

  createBag = (body: z.input<typeof CreateBagRequest>) =>
    this.#call({
      method: "POST",
      path: "/bags",
      json: CreateBagRequest.parse(body),
      response: CreateBagResponse,
    })

  /** `tag` is the one of the files that are here already. */
  head = (bagId: string, tag: string | null, base: Base) =>
    this.#ask(base, {
      method: "GET",
      path: `/bags/${id(bagId)}/head`,
      response: Head,
      ...(tag === null ? {} : { headers: { "If-None-Match": `"${tag}"` } }),
      notModified: (headers) => {
        const seq = headers.get(BAG_SEQ_HEADER)
        const versionId = headers.get(BAG_VERSION_ID_HEADER) ?? undefined
        const known = { resolvedTag: tag, versionId }
        return { ...known, seq: seq === null ? null : Number(seq) }
      },
    })

  resolved = (bagId: string, base: Base = { seq: 0, id: null }) =>
    this.#ask(base, {
      method: "GET",
      path: `/bags/${id(bagId)}/resolved`,
      response: ResolvedBagResponse,
    })

  missingBlobs = (bagId: string, sha256: string[]) =>
    this.#call({
      method: "POST",
      path: `/bags/${id(bagId)}/blobs/missing`,
      json: MissingBlobsRequest.parse({ sha256 }),
      response: MissingBlobsResponse,
    })

  putBlob = (bagId: string, sha256: string, bytes: Uint8Array) =>
    this.#call({
      method: "PUT",
      path: `/bags/${id(bagId)}/blobs/${id(sha256)}`,
      bytes,
      response: NoAnswer,
    })

  fetchBlobs = (bagId: string, sha256: string[]) =>
    this.#call({
      method: "POST",
      path: `/bags/${id(bagId)}/blobs/fetch`,
      json: FetchBlobsRequest.parse({ sha256 }),
      response: FetchBlobsResponse,
    })

  push = (bagId: string, body: z.input<typeof PushVersionRequest>) =>
    this.#call({
      method: "POST",
      path: `/bags/${id(bagId)}/versions`,
      json: PushVersionRequest.parse(body),
      response: PushVersionResponse,
    })

  listVersions = (
    bagId: string,
    query: { before?: number; limit?: number } = {}
  ) =>
    this.#call({
      method: "GET",
      path: `/bags/${id(bagId)}/versions`,
      query: ListVersionsRequest.parse(query),
      response: ListVersionsResponse,
    })

  restore = (
    bagId: string,
    seq: number,
    body: z.input<typeof RestoreVersionRequest>
  ) =>
    this.#call({
      method: "POST",
      path: `/bags/${id(bagId)}/versions/${seq}/restore`,
      json: RestoreVersionRequest.parse(body),
      response: RestoreVersionResponse,
    })

  listPacks = () =>
    this.#call({ method: "GET", path: "/packs", response: ListPacksResponse })

  addPack = (bagId: string, body: z.input<typeof AddPackRequest>) =>
    this.#call({
      method: "POST",
      path: `/bags/${id(bagId)}/packs`,
      json: AddPackRequest.parse(body),
      response: AddPackResponse,
    })

  removePack = (
    bagId: string,
    slug: string,
    query: z.input<typeof RemovePackRequest>
  ) =>
    this.#call({
      method: "DELETE",
      path: `/bags/${id(bagId)}/packs/${id(slug)}`,
      query: RemovePackRequest.parse(query),
      response: RemovePackResponse,
    })

  /** Asks also whether the bag has the version that this machine has. */
  async #ask<Schema extends z.ZodType>(
    { seq, id }: Base,
    call: Call<Schema>
  ): Promise<z.output<Schema>> {
    if (id === null) return this.#call(call)
    try {
      return await this.#call({ ...call, query: { baseSeq: seq, baseId: id } })
    } catch (error) {
      // The server was put back to a release that does not know the question.
      if (!(error instanceof ApiFailure) || error.code !== "validation")
        throw error
      return this.#call(call)
    }
  }

  async #call<Schema extends z.ZodType>(
    call: Call<Schema>
  ): Promise<z.output<Schema>> {
    for (let attempt = 1; ; attempt++) {
      const isLast = attempt === ATTEMPTS
      let wait = attempt * 500
      try {
        const answer = await this.#send(call)
        if (answer.status === 304)
          return call.response.parse(call.notModified?.(answer.headers))
        if (answer.ok) {
          const text = await answer.text()
          const parsed = call.response.safeParse(
            text === "" ? undefined : readJson(text)
          )
          if (parsed.success) return parsed.data
          throw new NetworkFailure(
            "The server gave an answer this version does not understand."
          )
        }
        const failure = await failureOf(answer)
        const mayPass = answer.status >= 500 || failure.code === "rate_limited"
        if (!mayPass || isLast) throw failure
        const seconds = failure.retryAfter ?? 0
        if (seconds > 10) throw failure
        if (seconds > 0) wait = seconds * 1000
      } catch (error) {
        if (error instanceof ApiFailure || error instanceof NetworkFailure)
          throw error
        if (isLast)
          throw new NetworkFailure(`Could not reach ${this.origin}.`, {
            cause: error,
          })
      }
      await this.#io.sleep(wait)
    }
  }

  async #send(call: Call<z.ZodType>): Promise<Response> {
    const url = new URL(`/api/v1${call.path}`, this.origin)
    for (const [key, value] of Object.entries(call.query ?? {}))
      if (value !== undefined) url.searchParams.set(key, String(value))
    const { version, platform } = this.#io
    const headers: Record<string, string> = {
      Accept: "application/json",
      [CLIENT_VERSION_HEADER]: `cli/${version} (${platform})`,
      ...call.headers,
    }
    if (this.#token) headers.Authorization = `Bearer ${this.#token}`
    let body: string | Uint8Array<ArrayBuffer> | undefined
    if (call.bytes) {
      headers["Content-Type"] = "application/octet-stream"
      body = new Uint8Array(call.bytes)
    } else if (call.json !== undefined) {
      headers["Content-Type"] = "application/json"
      body = JSON.stringify(call.json)
    }
    const isTransfer = call.path.includes("/blobs/")
    const answer = await this.#io.fetch(url, {
      method: call.method,
      headers,
      // The token must not follow a redirect to another place.
      redirect: "error",
      signal: AbortSignal.timeout(
        isTransfer ? TRANSFER_TIMEOUT_MS : TIMEOUT_MS
      ),
      ...(body === undefined ? {} : { body }),
    })
    this.latestVersion =
      answer.headers.get(LATEST_CLIENT_VERSION_HEADER) ?? this.latestVersion
    return answer
  }
}

const id = encodeURIComponent

function readJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

async function failureOf(answer: Response): Promise<ApiFailure> {
  const retryAfter = Number(answer.headers.get("Retry-After")) || null
  const parsed = ApiError.safeParse(readJson(await answer.text()))
  if (!parsed.success)
    return new ApiFailure(
      answer.status,
      answer.status === 401 ? "unauthorized" : `http_${answer.status}`,
      `The server answered with status ${answer.status}.`,
      undefined,
      retryAfter
    )
  const { code, message, details } = parsed.data.error
  return new ApiFailure(answer.status, code, message, details, retryAfter)
}
