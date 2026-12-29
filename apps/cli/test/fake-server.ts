import { createHash, randomUUID } from "node:crypto"
import {
  AddPackRequest,
  BAG_PARTS,
  BAG_SEQ_HEADER,
  BAG_VERSION_ID_HEADER,
  BagHeadRequest,
  BLOB_FETCH_BATCH,
  type Change,
  type Conflict,
  DEFAULT_LIMITS,
  DEFAULT_PARTS_OFF,
  DeviceCodeRequest,
  DeviceTokenRequest,
  FetchBlobsRequest,
  type FileEntry,
  findPathCollisions,
  isTombstone,
  LATEST_CLIENT_VERSION_HEADER,
  ListVersionsRequest,
  type Manifest,
  MissingBlobsRequest,
  manifestTag,
  mergeChanges,
  type PackRef,
  PushVersionRequest,
  RemovePackRequest,
  RestoreVersionRequest,
  resolveFiles,
  scanForSecrets,
  UpdateMachineRequest,
  UpdateSkillUpdatesRequest,
} from "@agentbag/contract"

type Version = {
  seq: number
  id: string
  manifest: Manifest
  packs: PackRef[]
  kind: string
  message?: string | null
  machineId: string
  restoredSeq: number | null
  conflicts: Conflict[]
}
type Bag = {
  id: string
  name: string
  slug: string
  versions: Version[]
  answers: Map<string, unknown>
}
type Pack = { slug: string; version: string; files: Record<string, string> }
type Request0 = { method: string; path: string; body: unknown }

class Failure extends Error {
  readonly status: number
  readonly code: string
  readonly details: unknown
  constructor(status: number, code: string, details?: unknown) {
    super(`fake: ${code}`)
    this.status = status
    this.code = code
    this.details = details
  }
}

export const sha = (data: string | Uint8Array) =>
  createHash("sha256").update(data).digest("hex")

/**
 * `/api/v1` in memory, for one account. It checks every request with the
 * contract's schemas and merges with the contract's own code.
 */
export class FakeServer {
  readonly bags: Bag[] = []
  readonly blobs = new Map<string, Uint8Array>()
  readonly packs: Pack[] = []
  readonly requests: Request0[] = []
  readonly machines = new Map<
    string,
    {
      id: string
      name: string
      bagId: string
      token: string
      agentsOff: string[]
      partsOff: string[]
    }
  >()
  /** Answers of `/device/token` before the token is given. */
  pollErrors: { code: string; details?: unknown }[] = []
  /** Throws, or changes the answer, before a request is handled. */
  intercept: (request: Request0) => Response | undefined | Promise<undefined> =
    () => undefined
  /** Called after a request was handled, before the answer is sent. */
  afterwards: (request: Request0) => void = () => {}
  /** A page of the history may be shorter than was asked for. */
  pageSize = 100
  plan = "free"
  /** `null` for a server from before the setting. */
  /** The servers that the tool asked, by address. */
  readonly origins = new Set<string>()
  skillUpdates: {
    enabled: boolean
    agents: string[]
    dailyCap: number
  } | null = {
    enabled: false,
    agents: ["claude", "codex", "copilot"],
    dailyCap: 3,
  }
  /** False for a server from before agents could be switched off. */
  hasAgentChoice = true
  /** False for a server from before the parts of the bag could. */
  hasPartChoice = true
  /** Set to `FIRST_PARTS` for a server from before the later parts. */
  parts: readonly string[] = BAG_PARTS
  /** False for a server from before the ids of versions. */
  hasVersionIds = true
  readOnly = false
  storageFull = false
  /** Paths in which the server finds a secret that the tool did not see. */
  secrets = new Set<string>()
  /** Seconds until the account may make a version again. */
  retryAfter = 0
  /** What a machine said last about its agents. */
  agentReports: unknown[] = []
  /** And about the parts of the bag. */
  partReports: unknown[] = []
  extraFiles: Record<string, unknown> = {}

  constructor() {
    this.addBag("personal")
  }

  addBag(slug: string): Bag {
    const id = randomUUID()
    const bag = { id, name: slug, slug, versions: [], answers: new Map() }
    this.bags.push(bag)
    return bag
  }

  get bag(): Bag {
    const [bag] = this.bags
    if (!bag) throw new Error("no bag")
    return bag
  }

  head(bag = this.bag): Version {
    return (
      bag.versions.at(-1) ?? {
        seq: 0,
        id: "",
        manifest: {},
        packs: [],
        kind: "sync",
        machineId: "",
        restoredSeq: null,
        conflicts: [],
      }
    )
  }

  /** The text of a file in the newest version. */
  text(path: string, bag = this.bag): string | undefined {
    const entry = this.resolve(bag).files[path]
    const bytes = entry && this.blobs.get(entry.sha256)
    return bytes && Buffer.from(bytes).toString("utf8")
  }

  /** A change made on the website. */
  async edit(files: Record<string, string | null>, bag = this.bag) {
    const head = this.head(bag)
    const manifest = { ...head.manifest }
    for (const [path, text] of Object.entries(files))
      if (text === null) delete manifest[path]
      else manifest[path] = this.store(text)
    this.append(bag, { ...head, manifest, kind: "web", conflicts: [] })
  }

  /** What a restore from a backup made at the version `seq` leaves. */
  goBackTo(seq: number, bag = this.bag) {
    bag.versions = bag.versions.filter((each) => each.seq <= seq)
    bag.answers.clear()
  }

  /** Gives what puts everything back as it is now, the machines' rows too. */
  backUp(bag = this.bag): () => void {
    const { seq } = this.head(bag)
    const rows = new Map(
      [...this.machines].map(([id, row]) => [id, structuredClone(row)])
    )
    return () => {
      this.goBackTo(seq, bag)
      this.machines.clear()
      for (const [id, row] of rows) this.machines.set(id, structuredClone(row))
    }
  }

  /** Switches an agent of a machine, as its owner does on the website. */
  choose(agent: string, on: boolean, machine = [...this.machines.values()][0]) {
    if (!machine) throw new Error("no machine")
    const others = machine.agentsOff.filter((each) => each !== agent)
    machine.agentsOff = on ? others : [...others, agent]
  }

  /** Switches a part of the bag for a machine, as on the website. */
  choosePart(
    part: string,
    on: boolean,
    machine = [...this.machines.values()][0]
  ) {
    if (!machine) throw new Error("no machine")
    const others = machine.partsOff.filter((each) => each !== part)
    machine.partsOff = on ? others : [...others, part]
  }

  count(method: string, pattern: RegExp): number {
    return this.requests.filter(
      (each) => each.method === method && pattern.test(each.path)
    ).length
  }

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    this.origins.add(url.origin)
    const path = url.pathname.replace(/^\/api\/v1/, "")
    const headers = new Headers(init?.headers)
    const raw = init?.body
    const body = typeof raw === "string" ? JSON.parse(raw) : (raw ?? undefined)
    const request = { method: init?.method ?? "GET", path, body }
    this.requests.push(request)
    if (!/^cli\/\S+ \(\w+\)$/.test(headers.get("X-Client-Version") ?? ""))
      throw new Error("no client version")
    try {
      const early = await this.intercept(request)
      if (early) return early
      const result = await this.#handle(request, url, headers)
      this.afterwards(request)
      if (result instanceof Response) return result
      return result === undefined
        ? new Response(null, { status: 204 })
        : Response.json(result, {
            headers: { [LATEST_CLIENT_VERSION_HEADER]: "9.9.9" },
          })
    } catch (error) {
      if (!(error instanceof Failure)) throw error
      const { code, message, details, status } = error
      const headers: Record<string, string> =
        code === "rate_limited" ? { "Retry-After": `${this.retryAfter}` } : {}
      const body = { error: { code, message, details } }
      return Response.json(body, { status, headers })
    }
  }

  async #handle(
    { method, path, body }: Request0,
    url: URL,
    headers: Headers
  ): Promise<unknown> {
    if (path === "/device/code") {
      const { installationId, machine } = DeviceCodeRequest.parse(body)
      const old = this.machines.get(installationId)
      this.machines.set(installationId, {
        id: old?.id ?? randomUUID(),
        name: machine.name,
        bagId: old?.bagId ?? this.bag.id,
        token: `token-${randomUUID()}`,
        agentsOff: old?.agentsOff ?? [],
        partsOff:
          old?.partsOff ??
          DEFAULT_PARTS_OFF.filter((part) => this.parts.includes(part)),
      })
      return {
        deviceCode: installationId,
        userCode: "BCDF-GHJK",
        verificationUri: "https://fake.test/device",
        verificationUriComplete: "https://fake.test/device?code=BCDF-GHJK",
        expiresIn: 900,
        interval: 5,
      }
    }
    if (path === "/device/token") {
      const { deviceCode } = DeviceTokenRequest.parse(body)
      const next = this.pollErrors.shift()
      if (next) throw new Failure(400, next.code, next.details)
      const machine = this.machines.get(deviceCode)
      if (!machine) throw new Failure(400, "expired_token")
      return {
        token: machine.token,
        machineId: machine.id,
        bagId: machine.bagId,
        account: { id: "ada", email: "ada@example.com" },
      }
    }

    const token = headers.get("Authorization")?.replace("Bearer ", "")
    const [installation, machine] =
      [...this.machines].find(([, each]) => each.token === token) ?? []
    if (!machine || !installation) throw new Failure(401, "unauthorized")
    const self = () => ({
      id: machine.id,
      name: machine.name,
      bagId: machine.bagId,
      readOnly: this.readOnly,
      ...(this.hasAgentChoice ? { agentsOff: machine.agentsOff } : {}),
      ...(this.hasPartChoice ? { partsOff: machine.partsOff } : {}),
      ...(this.hasPartChoice && this.parts.includes("plugins")
        ? { parts: [...this.parts] }
        : {}),
    })
    if (path === "/logout") {
      this.machines.delete(installation)
      return undefined
    }
    if (path === "/me")
      return {
        account: { id: "ada", email: "ada@example.com" },
        plan: this.plan,
        limits: { ...DEFAULT_LIMITS, bags: 1, machines: 2, historyDays: 30 },
        machine: self(),
        ...(this.skillUpdates ? { skillUpdates: this.skillUpdates } : {}),
      }
    if (path === "/skill-updates" && this.skillUpdates) {
      const changes = UpdateSkillUpdatesRequest.parse(body)
      const isSwitchOff = JSON.stringify(changes) === '{"enabled":false}'
      if (this.plan === "free" && !isSwitchOff)
        throw new Failure(403, "forbidden_plan")
      this.skillUpdates = { ...this.skillUpdates, ...changes }
      return this.skillUpdates
    }
    if (path === "/machine") {
      const { bagId, agentChoice, agentReports, partChoice, partReports } =
        UpdateMachineRequest.parse(body)
      if (!this.hasPartChoice && (partChoice || partReports))
        throw new Failure(400, "validation")
      if (partChoice && !this.parts.includes(partChoice.part))
        throw new Failure(400, "validation")
      if (partChoice) this.choosePart(partChoice.part, partChoice.on, machine)
      if (partReports) this.partReports = partReports
      if (!this.hasAgentChoice && (agentChoice || agentReports))
        throw new Failure(400, "validation")
      if (bagId) machine.bagId = bagId
      if (agentChoice) this.choose(agentChoice.agent, agentChoice.on, machine)
      if (agentReports) this.agentReports = agentReports
      return self()
    }
    if (path === "/packs")
      return {
        packs: this.packs.map(({ slug, version }) => ({
          slug,
          name: slug,
          summary: `The ${slug} pack`,
          tier: "free",
          agents: ["claude"],
          latestVersion: version,
          changelog: "",
          canAdd: true,
        })),
      }
    if (path === "/bags")
      return {
        bags: this.bags.map((each) => ({
          id: each.id,
          name: each.name,
          slug: each.slug,
          seq: this.head(each).seq,
          readOnly: false,
        })),
      }

    const [, bagId, rest = ""] = /^\/bags\/([^/]+)\/(.+)$/.exec(path) ?? []
    const bag = this.bags.find(({ id }) => id === bagId)
    if (!bag) throw new Failure(404, "not_found")
    const head = this.head(bag)
    const tag = await manifestTag(head.manifest, head.packs)
    const { files } = this.resolve(bag)
    const resolvedTag = sha(JSON.stringify(files) + tag)
    const answer = () => {
      const query = Object.fromEntries(url.searchParams)
      if (!this.hasVersionIds && url.search !== "")
        throw new Failure(400, "validation")
      const base = BagHeadRequest.parse(query)
      const isAsked = base.baseSeq !== undefined
      return {
        seq: head.seq,
        tag,
        resolvedTag,
        ...(this.hasVersionIds && head.seq > 0 ? { versionId: head.id } : {}),
        ...(isAsked ? { isBaseKnown: this.#isKnown(bag, base) } : {}),
      }
    }

    if (rest === "head") {
      const { seq, versionId, ...others } = answer()
      if (headers.get("If-None-Match") !== `"${resolvedTag}"`)
        return { seq, versionId, ...others }
      const named = versionId ? { [BAG_VERSION_ID_HEADER]: versionId } : {}
      return new Response(null, {
        status: 304,
        headers: { [BAG_SEQ_HEADER]: String(seq), ...named },
      })
    }
    if (rest === "resolved")
      return {
        ...answer(),
        own: head.manifest,
        packs: head.packs.map(({ slug }) => ({
          slug,
          version: this.#pack(slug).version,
        })),
        files: { ...files, ...this.extraFiles },
      }
    if (rest === "blobs/missing")
      return {
        missing: MissingBlobsRequest.parse(body).sha256.filter(
          (each) => !this.blobs.has(each)
        ),
      }
    if (rest === "blobs/fetch") {
      const { sha256 } = FetchBlobsRequest.parse(body)
      if (sha256.length > BLOB_FETCH_BATCH) throw new Failure(400, "validation")
      // A small answer, so that the tool has to ask again.
      const [now, later] = [sha256.slice(0, 3), sha256.slice(3)]
      return {
        blobs: now.map((each) => ({
          sha256: each,
          data: Buffer.from(this.#blob(each)).toString("base64"),
        })),
        rest: later,
      }
    }
    if (rest.startsWith("blobs/") && method === "PUT") {
      if (!(body instanceof Uint8Array)) throw new Failure(400, "validation")
      const hash = rest.slice("blobs/".length)
      if (this.blobs.has(hash)) return undefined
      if (this.storageFull) throw new Failure(413, "storage_full")
      if (body.length > DEFAULT_LIMITS.maxFileBytes)
        throw new Failure(413, "too_large")
      if (sha(body) !== hash) throw new Failure(422, "hash_mismatch")
      if (scanForSecrets(body).length > 0)
        throw new Failure(422, "secret_detected")
      this.blobs.set(hash, body)
      return undefined
    }
    if (rest === "versions" && method === "GET") {
      const query = Object.fromEntries(url.searchParams)
      const { before = Infinity, limit } = ListVersionsRequest.parse(query)
      const versions = bag.versions
        .filter(({ seq }) => seq < before)
        .toReversed()
        .slice(0, Math.min(limit, this.pageSize))
        .map(
          async ({
            seq,
            manifest,
            packs,
            kind,
            message = null,
            restoredSeq,
            conflicts,
          }) => ({
            seq,
            tag: await manifestTag(manifest, packs),
            kind,
            message,
            createdAt: "2026-12-28T10:00:00.000Z",
            machine: null,
            restoredSeq,
            conflicts,
          })
        )
      return { versions: await Promise.all(versions) }
    }

    // Everything below makes a version, once for each change id.
    const once = async (id: string, make: () => Promise<unknown>) => {
      const answer = bag.answers.get(id) ?? (await make())
      bag.answers.set(id, answer)
      return answer
    }
    if (rest === "versions")
      return this.#push(bag, PushVersionRequest.parse(body), machine.id, once)
    const [, seq] = /^versions\/(\d+)\/restore$/.exec(rest) ?? []
    if (seq) {
      const { changeId } = RestoreVersionRequest.parse(body)
      return once(changeId, async () => {
        const old = bag.versions.find((each) => each.seq === Number(seq))
        if (!old) throw new Failure(404, "not_found")
        const { manifest, packs } = old
        // The same content makes no version: the answer is the head.
        if ((await manifestTag(manifest, packs)) === tag)
          return { seq: head.seq, tag }
        const restoredSeq = Number(seq)
        const kind = "undo"
        const message = null
        const next = { ...head, manifest, packs, kind, message, restoredSeq }
        return this.append(bag, { ...next, conflicts: [] })
      })
    }
    if (rest === "packs") {
      const { changeId, slug, pin = null } = AddPackRequest.parse(body)
      this.#pack(slug)
      return once(changeId, async () =>
        this.append(bag, {
          ...head,
          kind: "pack",
          packs: [...head.packs, { slug, pin }],
        })
      )
    }
    if (rest.startsWith("packs/") && method === "DELETE") {
      const query = Object.fromEntries(url.searchParams)
      const { changeId } = RemovePackRequest.parse(query)
      const packs = head.packs.filter(({ slug }) => slug !== rest.slice(6))
      return once(changeId, async () =>
        this.append(bag, { ...head, kind: "pack", packs })
      )
    }
    throw new Failure(404, "not_found")
  }

  #isKnown(bag: Bag, { baseSeq = 0, baseId }: BagHeadRequest) {
    if (baseSeq > this.head(bag).seq) return false
    const base = bag.versions.find(({ seq }) => seq === baseSeq)
    return !base || !baseId || base.id === baseId
  }

  async #push(
    bag: Bag,
    push: PushVersionRequest,
    machineId: string,
    once: (id: string, make: () => Promise<unknown>) => Promise<unknown>
  ) {
    const { changeId, baseSeq, baseId, changes, message, kind } = push
    if (this.readOnly) throw new Failure(403, "forbidden_plan")
    if (!this.hasVersionIds && baseId) throw new Failure(400, "validation")
    if (kind === "agent" && !this.skillUpdates?.enabled)
      throw new Failure(400, "validation")
    return once(changeId, async () => {
      const missing = changes.flatMap((change) =>
        change.op === "put" && !this.blobs.has(change.sha256)
          ? [change.sha256]
          : []
      )
      if (missing.length > 0)
        throw new Failure(409, "missing_blobs", { missing })
      const head = this.head(bag)
      const known = Object.values(head.manifest).map((entry) =>
        isTombstone(entry) ? "" : entry.sha256
      )
      const isMore = (each: Change) =>
        each.op === "put" && !known.includes(each.sha256)
      if (this.storageFull && changes.some(isMore))
        throw new Failure(413, "storage_full")
      const secrets = changes.filter(({ path }) => this.secrets.has(path))
      if (secrets.length > 0) {
        const paths = secrets.map(({ path }) => path)
        throw new Failure(422, "secret_detected", { paths })
      }
      if (this.retryAfter > 0)
        throw new Failure(429, "rate_limited", { retryAfter: this.retryAfter })
      if (!this.#isKnown(bag, push))
        throw baseId
          ? new Failure(409, "unknown_base")
          : new Failure(400, "validation")
      const base = bag.versions.find(({ seq }) => seq === baseSeq)?.manifest
      const { manifest, conflicts, changed } = mergeChanges({
        base: base ?? {},
        head: head.manifest,
        changes,
        // Version 0, or one that the cleanup has deleted.
        baseIsEmpty: !base,
        packFiles: new Map(Object.entries(this.#layer(head.packs))),
      })
      const collisions = findPathCollisions(Object.keys(manifest))
      if (collisions.length > 0)
        throw new Failure(409, "path_collision", { collisions })
      const { seq, id } = changed
        ? this.append(bag, {
            ...head,
            manifest,
            conflicts,
            machineId,
            kind: kind ?? "sync",
            message,
            restoredSeq: null,
          })
        : head
      const named = this.hasVersionIds && id ? { versionId: id } : {}
      return { seq, tag: "tag", created: changed, conflicts, ...named }
    })
  }

  append(bag: Bag, version: Version) {
    const seq = this.head(bag).seq + 1
    const id = randomUUID()
    bag.versions.push({ ...version, seq, id })
    return { seq, id, tag: "tag" }
  }

  resolve(bag: Bag) {
    const { manifest, packs } = this.head(bag)
    const layers = packs.map((each) => this.#layer([each]))
    const files = Object.fromEntries(
      Object.entries(resolveFiles(layers, manifest)).map(([path, file]) => [
        path,
        {
          ...file,
          source:
            file.source === "own" ? "own" : (packs[file.source]?.slug ?? ""),
        },
      ])
    )
    return { files }
  }

  #layer(packs: PackRef[]): Record<string, FileEntry> {
    const manifest: Record<string, FileEntry> = {}
    for (const { slug } of packs)
      for (const [path, text] of Object.entries(this.#pack(slug).files))
        manifest[path] = this.store(text)
    return manifest
  }

  store(text: string): FileEntry {
    const bytes = Buffer.from(text)
    this.blobs.set(sha(bytes), bytes)
    return { sha256: sha(bytes), size: bytes.length }
  }

  #pack(slug: string): Pack {
    const pack = this.packs.find((each) => each.slug === slug)
    if (!pack) throw new Failure(404, "not_found")
    return pack
  }

  #blob(hash: string): Uint8Array {
    const bytes = this.blobs.get(hash)
    if (!bytes) throw new Failure(404, "not_found")
    return bytes
  }

  isGone(path: string): boolean {
    const entry = this.head().manifest[path]
    return !entry || isTombstone(entry)
  }
}
