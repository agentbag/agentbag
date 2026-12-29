import { z } from "zod"
import { SKILL_UPDATE_AGENTS } from "./agents.ts"
import {
  BLOB_FETCH_BATCH,
  BLOB_MISSING_BATCH,
  MAX_PUSH_CHANGES,
  MAX_SKILL_UPDATE_RUNS,
} from "./limits.ts"
import {
  Change,
  FileEntry,
  ReceivedManifest,
  ResolvedFile,
  Sha256,
  Tombstone,
  UnknownEntry,
} from "./manifest.ts"
import { BAG_PARTS } from "./parts.ts"
import { ItemName, SafePath } from "./paths.ts"

/*
 * The schemas of `/api/v1`. Old command line tools stay in use for months, so:
 * - a request is strict: an unknown key is refused;
 * - a response is read tolerantly: unknown keys are dropped, and a value out of
 *   a list (a plan, a kind, an error code) is any text. The known values are
 *   exported next to it. An entry of a new kind reads as "unknown", see
 *   `isUnknownEntry`. A limit may be `null`, which means that there is none.
 * Never remove or narrow a response field, or require a new request field.
 */

export const CLIENT_VERSION_HEADER = "X-Client-Version"
export const LATEST_CLIENT_VERSION_HEADER = "X-Latest-Client-Version"
/** The number of a bag's newest version, also on a 304, which has no body. */
export const BAG_SEQ_HEADER = "X-Bag-Seq"
/** Its `versionId`, for the same reason. */
export const BAG_VERSION_ID_HEADER = "X-Bag-Version-Id"

// Errors

export const ERROR_CODES = [
  "unauthorized",
  "forbidden_plan",
  "not_found",
  "validation",
  "missing_blobs",
  /**
   * The version that a push was made on is not one of this bag: the server went
   * back to an older state. Only a push with a `baseId` gets it.
   */
  "unknown_base",
  /** The bytes of a blob do not have the hash in its address. */
  "hash_mismatch",
  "secret_detected",
  /** One file is over the file limit. */
  "too_large",
  /** The account has no room left. */
  "storage_full",
  /** The merged paths cannot all be written to one disk. */
  "path_collision",
  "rate_limited",
  "authorization_pending",
  "slow_down",
  "expired_token",
  "access_denied",
  /** A fault on the server's side. Trying again later may help. */
  "internal",
] as const
export type ErrorCode = (typeof ERROR_CODES)[number]

export const ApiError = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
})
export type ApiError = z.infer<typeof ApiError>

/** The `details` of a `missing_blobs` error. */
export const MissingBlobsDetails = z.object({ missing: z.array(Sha256) })
export type MissingBlobsDetails = z.infer<typeof MissingBlobsDetails>

/** The `details` of a `secret_detected` error of a push, not of an upload. */
export const SecretDetectedDetails = z.object({ paths: z.array(z.string()) })
export type SecretDetectedDetails = z.infer<typeof SecretDetectedDetails>

/** The `details` of a `path_collision` error. Kinds: `PATH_COLLISION_KINDS`. */
export const PathCollisionDetails = z.object({
  collisions: z.array(
    z.object({ kind: z.string(), paths: z.array(z.string()) })
  ),
})
export type PathCollisionDetails = z.infer<typeof PathCollisionDetails>

// Shared parts

const Nothing = z.strictObject({})
/** A 204 has no body today. Whatever a later server sends there is ignored. */
const NoContent = z.unknown().transform((): undefined => undefined)
const Count = z.int().nonnegative()
/** `null` means no limit. */
const Limit = Count.nullable()
/** The largest number that the server's column for versions holds. */
const MAX_VERSION = 2_147_483_647
const VersionNumber = z.int().positive().max(MAX_VERSION)
const Text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^\P{Cc}*$/u, { error: "Control characters are not allowed" })
/**
 * People approve a machine by what it says about itself, so that must read as
 * it is written: no characters that are invisible or that turn the direction of
 * the text.
 */
const PlainText = (max: number) =>
  Text(max).regex(/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]*$/u, {
    error: "Invisible characters are not allowed",
  })
const MachineName = PlainText(64)
const MachineSystem = PlainText(100)
const ToolVersion = PlainText(50)
/** Agent names are not limited to the ones this server knows. */
const AgentNames = z.array(ItemName).max(50)

const Account = z.object({ id: z.string(), email: z.string() })

const Machine = z.object({
  id: z.string(),
  name: z.string(),
  bagId: z.string(),
  readOnly: z.boolean(),
  /**
   * The agents that the user switched off for this machine. A server that does
   * not send it takes no `agentReports` and no `agentChoice` either.
   */
  agentsOff: z.array(z.string()).optional(),
  /**
   * The parts of the bag that this machine does not sync. Known values:
   * `BAG_PARTS`. A server that does not send it takes no `partReports` and no
   * `partChoice` either.
   */
  partsOff: z.array(z.string()).optional(),
  /**
   * The parts that this server knows. One that does not send it knows
   * `FIRST_PARTS`. It refuses a choice about any other part.
   */
  parts: z.array(z.string()).optional(),
})

const Bag = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  /** The number of the newest version, 0 for a bag that has none. */
  seq: Count,
  readOnly: z.boolean(),
})

/** Known values of a conflict's `winner`. */
export const CONFLICT_WINNERS = ["incoming", "head"] as const

/** `null` where a side of the conflict had no file of the bag's own. */
const ConflictSide = z.union([Tombstone, FileEntry, UnknownEntry]).nullable()

const ConflictEntry = z.object({
  path: z.string(),
  winner: z.string(),
  kept: ConflictSide,
  replaced: ConflictSide,
})

/** Whether the user's agents improve the user's own skills after a session. */
const SkillUpdates = z.object({
  enabled: z.boolean(),
  /** Known values: `SKILL_UPDATE_AGENTS`. */
  agents: z.array(z.string()),
  /** How often a day one machine may start an agent. */
  dailyCap: Count,
})

const NewVersion = z.object({ seq: Count, tag: z.string() })

/**
 * The version that a machine has. A number alone is not enough: after the
 * server went back to an older state, another version can get the same one. A
 * server that does not send `versionId` refuses these.
 */
const Base = z.strictObject({
  baseSeq: z.coerce.number().pipe(Count.max(MAX_VERSION)).optional(),
  baseId: z.uuid().optional(),
})

// Path parameters

export const BagParams = z.strictObject({ id: z.uuid() })
export type BagParams = z.infer<typeof BagParams>

export const BlobParams = z.strictObject({ id: z.uuid(), sha256: Sha256 })
export type BlobParams = z.infer<typeof BlobParams>

export const VersionParams = z.strictObject({
  id: z.uuid(),
  seq: z.coerce.number().pipe(VersionNumber),
})
export type VersionParams = z.infer<typeof VersionParams>

export const BagPackParams = z.strictObject({ id: z.uuid(), slug: ItemName })
export type BagPackParams = z.infer<typeof BagPackParams>

// POST /device/code

export const DeviceCodeRequest = z.strictObject({
  installationId: z.uuid(),
  machine: z.strictObject({
    name: MachineName,
    os: MachineSystem,
    agents: AgentNames,
    cliVersion: ToolVersion,
  }),
})
export type DeviceCodeRequest = z.infer<typeof DeviceCodeRequest>

export const DeviceCodeResponse = z.object({
  deviceCode: z.string(),
  userCode: z.string(),
  verificationUri: z.string(),
  verificationUriComplete: z.string(),
  /** Seconds. */
  expiresIn: z.number(),
  /** Seconds between two polls. */
  interval: z.number(),
})
export type DeviceCodeResponse = z.infer<typeof DeviceCodeResponse>

// POST /device/token

export const DeviceTokenRequest = z.strictObject({
  deviceCode: z.string().min(1).max(200),
})
export type DeviceTokenRequest = z.infer<typeof DeviceTokenRequest>

export const DeviceTokenResponse = z.object({
  token: z.string(),
  machineId: z.string(),
  bagId: z.string(),
  account: Account,
})
export type DeviceTokenResponse = z.infer<typeof DeviceTokenResponse>

// POST /logout

export const LogoutRequest = Nothing
export type LogoutRequest = z.infer<typeof LogoutRequest>

export const LogoutResponse = NoContent
export type LogoutResponse = z.infer<typeof LogoutResponse>

// GET /me

export const MeRequest = Nothing
export type MeRequest = z.infer<typeof MeRequest>

export const MeResponse = z.object({
  account: Account,
  /**
   * Known values: `PLANS`. An account on Max is told as "pro", which older tools
   * know: they switch skill updates off for a plan they have never heard of. All
   * that differs is in `limits`.
   */
  plan: z.string(),
  limits: z.object({
    maxFileBytes: Limit,
    maxBagFiles: Limit,
    maxBagBytes: Limit,
    maxAccountBytes: Limit,
    bags: Limit,
    machines: Limit,
    historyDays: Limit,
  }),
  machine: Machine,
  /** The stored setting. It applies on Pro only. */
  skillUpdates: SkillUpdates.optional(),
})
export type MeResponse = z.infer<typeof MeResponse>

// PATCH /machine

/**
 * Known values of what the tool did with an agent it found. `synced`: the bag
 * goes into it. `off`: the tool stays out of it. `new`: it came after the setup,
 * which has to run again before anything of it is read.
 */
export const AGENT_STATES = ["synced", "off", "new"] as const
export type AgentState = (typeof AGENT_STATES)[number]

const AgentReport = z.strictObject({
  agent: ItemName,
  /** Not limited to the known ones, so that a newer tool is not refused. */
  state: ItemName,
  /** When the tool last wrote something for it, in UTC. */
  writtenAt: z.iso.datetime().optional(),
  /** Agents that are on and read a folder that this one reads too. */
  sharedWith: AgentNames.optional(),
})
export type AgentReport = z.infer<typeof AgentReport>

/** Known values of what the tool did with a part of the bag at its last sync. */
export const PART_STATES = ["synced", "off"] as const

const PartReport = z.strictObject({ part: ItemName, state: ItemName })
export type PartReport = z.infer<typeof PartReport>

export const UpdateMachineRequest = z.strictObject({
  name: MachineName.optional(),
  agents: AgentNames.optional(),
  cliVersion: ToolVersion.optional(),
  bagId: z.uuid().optional(),
  agentReports: z.array(AgentReport).max(50).optional(),
  /** Switches one agent on or off for this machine. The others stay. */
  agentChoice: z.strictObject({ agent: ItemName, on: z.boolean() }).optional(),
  partReports: z.array(PartReport).max(50).optional(),
  /** Switches one part of the bag on or off for this machine. */
  partChoice: z
    .strictObject({ part: z.enum(BAG_PARTS), on: z.boolean() })
    .optional(),
})
export type UpdateMachineRequest = z.infer<typeof UpdateMachineRequest>

export const UpdateMachineResponse = Machine
export type UpdateMachineResponse = z.infer<typeof UpdateMachineResponse>

// PATCH /skill-updates

export const UpdateSkillUpdatesRequest = z.strictObject({
  enabled: z.boolean().optional(),
  agents: z
    .array(z.enum(SKILL_UPDATE_AGENTS))
    .refine((agents) => new Set(agents).size === agents.length, {
      error: "An agent may appear only once",
    })
    .optional(),
  dailyCap: z.int().min(1).max(MAX_SKILL_UPDATE_RUNS).optional(),
})
export type UpdateSkillUpdatesRequest = z.infer<
  typeof UpdateSkillUpdatesRequest
>

export const UpdateSkillUpdatesResponse = SkillUpdates
export type UpdateSkillUpdatesResponse = z.infer<
  typeof UpdateSkillUpdatesResponse
>

// GET /bags, POST /bags

export const ListBagsRequest = Nothing
export type ListBagsRequest = z.infer<typeof ListBagsRequest>

export const ListBagsResponse = z.object({ bags: z.array(Bag) })
export type ListBagsResponse = z.infer<typeof ListBagsResponse>

export const CreateBagRequest = z.strictObject({ name: Text(64) })
export type CreateBagRequest = z.infer<typeof CreateBagRequest>

export const CreateBagResponse = Bag
export type CreateBagResponse = z.infer<typeof CreateBagResponse>

// GET /bags/:id/head

/** Sent in the query of the address, where numbers arrive as text. */
export const BagHeadRequest = Base
export type BagHeadRequest = z.infer<typeof BagHeadRequest>

export const BagHeadResponse = z.object({
  seq: Count,
  /** Changes with the bag's own files and pack list. */
  tag: z.string(),
  /** Changes with the files a machine receives, so also with a pack release. */
  resolvedTag: z.string(),
  /** The id of the newest version. Not there for a bag that has none. */
  versionId: z.string().optional(),
  /**
   * Whether the bag has the version of `baseSeq` and `baseId`, or had it until
   * the cleanup of the history. Only there when the request names one.
   */
  isBaseKnown: z.boolean().optional(),
})
export type BagHeadResponse = z.infer<typeof BagHeadResponse>

// GET /bags/:id/resolved

/** Sent in the query of the address. */
export const ResolvedBagRequest = Base
export type ResolvedBagRequest = z.infer<typeof ResolvedBagRequest>

/** The `source` of a file that is the bag's own; any other is a pack's slug. */
export const OWN_SOURCE = "own"

export const ResolvedBagResponse = BagHeadResponse.extend({
  own: ReceivedManifest,
  packs: z.array(z.object({ slug: z.string(), version: z.string() })),
  files: z.record(z.string(), z.union([ResolvedFile, UnknownEntry])),
  /**
   * The packs' files left out of `files`, because their paths cannot be on one
   * disk with others. `source` is the pack's slug. Known values of `reason`:
   * `PATH_COLLISION_KINDS`.
   */
  skipped: z
    .array(
      z.object({ path: z.string(), reason: z.string(), source: z.string() })
    )
    .optional(),
})
export type ResolvedBagResponse = z.infer<typeof ResolvedBagResponse>

// POST /bags/:id/blobs/missing

export const MissingBlobsRequest = z.strictObject({
  sha256: z.array(Sha256).max(BLOB_MISSING_BATCH),
})
export type MissingBlobsRequest = z.infer<typeof MissingBlobsRequest>

export const MissingBlobsResponse = z.object({ missing: z.array(Sha256) })
export type MissingBlobsResponse = z.infer<typeof MissingBlobsResponse>

// PUT /bags/:id/blobs/:sha256

/** The raw bytes of the file. Its size is checked against the limits. */
export const PutBlobRequest = z.instanceof(Uint8Array)
export type PutBlobRequest = z.infer<typeof PutBlobRequest>

export const PutBlobResponse = NoContent
export type PutBlobResponse = z.infer<typeof PutBlobResponse>

// POST /bags/:id/blobs/fetch

export const FetchBlobsRequest = z.strictObject({
  sha256: z.array(Sha256).max(BLOB_FETCH_BATCH),
})
export type FetchBlobsRequest = z.infer<typeof FetchBlobsRequest>

export const FetchBlobsResponse = z.object({
  blobs: z.array(z.object({ sha256: Sha256, data: z.base64() })),
  /** Asked for but left out to keep the answer small: ask again for these. */
  rest: z.array(Sha256),
})
export type FetchBlobsResponse = z.infer<typeof FetchBlobsResponse>

// POST /bags/:id/versions

export const PushVersionRequest = z.strictObject({
  changeId: z.uuid(),
  /** The version the changes were made on, 0 for a machine that never pulled. */
  baseSeq: Count.max(MAX_VERSION),
  /** Its `versionId`. With it, a base that is not known is `unknown_base`. */
  baseId: z.uuid().optional(),
  changes: z
    .array(Change)
    .max(MAX_PUSH_CHANGES)
    .refine(
      (changes) => new Set(changes.map((c) => c.path)).size === changes.length,
      { error: "A path may appear only once" }
    ),
  message: Text(500).optional(),
  /** Set when an agent improved a skill after a session, not the user. */
  kind: z.literal("agent").optional(),
})
export type PushVersionRequest = z.infer<typeof PushVersionRequest>

export const PushVersionResponse = NewVersion.extend({
  created: z.boolean(),
  conflicts: z.array(ConflictEntry),
  /** The id of the version of `seq`. */
  versionId: z.string().optional(),
})
export type PushVersionResponse = z.infer<typeof PushVersionResponse>

// GET /bags/:id/versions

/** Known values of a version's `kind`. */
export const VERSION_KINDS = ["sync", "web", "undo", "pack", "agent"] as const
export type VersionKind = (typeof VERSION_KINDS)[number]

/** The query of the address, where numbers arrive as text. */
export const ListVersionsRequest = z.strictObject({
  before: z.coerce.number().pipe(VersionNumber).optional(),
  limit: z.coerce.number().pipe(z.int().min(1).max(100)).default(50),
})
export type ListVersionsRequest = z.infer<typeof ListVersionsRequest>

export const ListVersionsResponse = z.object({
  versions: z.array(
    z.object({
      seq: Count,
      tag: z.string(),
      kind: z.string(),
      message: z.string().nullable(),
      /** ISO 8601, UTC. */
      createdAt: z.string(),
      /** `null` for a change made on the website or by a removed machine. */
      machine: z.object({ id: z.string(), name: z.string() }).nullable(),
      restoredSeq: Count.nullable(),
      conflicts: z.array(ConflictEntry),
    })
  ),
})
export type ListVersionsResponse = z.infer<typeof ListVersionsResponse>

// POST /bags/:id/versions/:seq/restore

/** What a restore takes: the version's own files or what a conflict replaced. */
export const RESTORE_SOURCES = ["version", "replaced"] as const
export type RestoreSource = (typeof RESTORE_SOURCES)[number]

export const RestoreVersionRequest = z
  .strictObject({
    changeId: z.uuid(),
    /** Only this file. Without it the whole version. */
    path: SafePath.optional(),
    from: z.enum(RESTORE_SOURCES).default("version"),
  })
  .refine(({ from, path }) => from === "version" || path !== undefined, {
    error: "Replaced content is restored for one path",
    path: ["path"],
  })
export type RestoreVersionRequest = z.infer<typeof RestoreVersionRequest>

export const RestoreVersionResponse = NewVersion
export type RestoreVersionResponse = z.infer<typeof RestoreVersionResponse>

// GET /packs

/** Known values of a pack's `tier`. */
export const PACK_TIERS = ["free", "paid"] as const
export type PackTier = (typeof PACK_TIERS)[number]

export const ListPacksRequest = Nothing
export type ListPacksRequest = z.infer<typeof ListPacksRequest>

export const ListPacksResponse = z.object({
  packs: z.array(
    z.object({
      slug: z.string(),
      name: z.string(),
      summary: z.string(),
      tier: z.string(),
      agents: z.array(z.string()),
      latestVersion: z.string(),
      /** What is new in the latest version. */
      changelog: z.string(),
      /** Whether the account's plan has this pack. */
      canAdd: z.boolean(),
    })
  ),
})
export type ListPacksResponse = z.infer<typeof ListPacksResponse>

// POST /bags/:id/packs

export const AddPackRequest = z.strictObject({
  changeId: z.uuid(),
  slug: ItemName,
  /** A release to stay on. Without it the bag follows the latest. */
  pin: z.string().min(1).max(64).nullable().optional(),
})
export type AddPackRequest = z.infer<typeof AddPackRequest>

export const AddPackResponse = NewVersion
export type AddPackResponse = z.infer<typeof AddPackResponse>

// DELETE /bags/:id/packs/:slug

/** Sent in the query of the address, since a DELETE body may get lost. */
export const RemovePackRequest = z.strictObject({ changeId: z.uuid() })
export type RemovePackRequest = z.infer<typeof RemovePackRequest>

export const RemovePackResponse = NewVersion
export type RemovePackResponse = z.infer<typeof RemovePackResponse>
