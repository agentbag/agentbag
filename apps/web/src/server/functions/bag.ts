import {
  DEFAULT_LIMITS,
  type ErrorCode,
  ItemName,
  Sha256,
} from "@agentbag/contract"
import { createServerFn } from "@tanstack/react-start"
import { z } from "zod"
import * as bagEdits from "../services/bagEdits"
import * as bagView from "../services/bagView"
import { ServiceError } from "../services/errors"
import * as skills from "../services/skills"
import * as versions from "../services/versions"
import { hideFaults } from "./faults"
import { signedInAccount } from "./signed-in"

const BagId = z.uuid()
const Seq = z.int().positive()
const Path = z.string().min(1).max(512)
const PackSlug = z.string().min(1).max(100)
const Commit = z.string().regex(/^[0-9a-f]{40}$/)

/** Everything on the Bag page except its history. `null` without a bag. */
export const bagScreen = createServerFn()
  .validator(z.strictObject({ slug: z.string().max(100).optional() }))
  .handler(
    hideFaults(async ({ data }) =>
      bagView.screen(await signedInAccount(), data.slug)
    )
  )

export const bagFile = createServerFn()
  .validator(
    z.strictObject({
      bagId: BagId,
      path: Path,
      /** All of a long text, to edit it. */
      whole: z.boolean().default(false),
    })
  )
  .handler(
    hideFaults(async ({ data: { bagId, path, whole } }) =>
      bagView.file(await signedInAccount(), bagId, path, { whole })
    )
  )

export const bagHistory = createServerFn()
  .validator(z.strictObject({ bagId: BagId, before: Seq.optional() }))
  .handler(
    hideFaults(async ({ data }) =>
      bagView.history(await signedInAccount(), data.bagId, data.before)
    )
  )

export const bagVersion = createServerFn()
  .validator(z.strictObject({ bagId: BagId, seq: Seq }))
  .handler(
    hideFaults(async ({ data }) =>
      bagView.version(await signedInAccount(), data.bagId, data.seq)
    )
  )

export const bagFileChange = createServerFn()
  .validator(
    z.strictObject({
      bagId: BagId,
      seq: Seq,
      path: Path,
      compare: z.enum(["parent", "replaced"]),
    })
  )
  .handler(
    hideFaults(async ({ data: { bagId, seq, path, compare } }) =>
      bagView.fileChange(await signedInAccount(), bagId, seq, path, compare)
    )
  )

/** A server of the catalogue as the page showed it. */
const CatalogServer = {
  entry: z.string().min(1).max(200),
  version: z.string().max(255),
}

const Change = z.discriminatedUnion("do", [
  z.strictObject({ do: z.literal("undo") }),
  z.strictObject({ do: z.literal("restore"), seq: Seq }),
  z.strictObject({
    do: z.literal("restore-file"),
    seq: Seq,
    path: Path,
    from: z.enum(["version", "replaced"]),
  }),
  z.strictObject({ do: z.literal("use-pack-version"), path: Path }),
  z.strictObject({
    do: z.literal("add-pack"),
    slug: PackSlug,
    /** A release to stay on. Without one the bag follows the latest. */
    pin: z.string().min(1).max(64).nullable(),
  }),
  z.strictObject({ do: z.literal("remove-pack"), slug: PackSlug }),
  z.strictObject({
    do: z.literal("write"),
    path: Path,
    /** Longer than a file may be, so that the server can say so. */
    text: z.string().max(4 * DEFAULT_LIMITS.maxFileBytes),
    /** The hash of the content that is replaced, `null` for a new file. */
    base: Sha256.nullable(),
  }),
  z.strictObject({ do: z.literal("remove-file"), path: Path }),
  z.strictObject({
    do: z.literal("switch-plugin"),
    path: Path,
    on: z.boolean(),
  }),
  z.strictObject({ do: z.literal("remove-item"), id: Path }),
  z.strictObject({
    do: z.literal("add-server"),
    ...CatalogServer,
    /** Which of its ways to run, and what the person wants besides. */
    option: z.int().nonnegative().max(100),
    include: z.array(z.string().max(2_100)).max(400),
    name: ItemName,
  }),
  z.strictObject({
    do: z.literal("update-server"),
    ...CatalogServer,
    path: Path,
  }),
  // The commit and the tag say which files the person looked at.
  z.strictObject({ do: z.literal("add-skill"), id: z.uuid(), commit: Commit }),
  z.strictObject({
    do: z.literal("add-skill-from-address"),
    repository: z.string().regex(/^[^/]{1,100}\/[^/]{1,100}$/),
    path: z.string().max(512),
    commit: Commit,
    tag: z.string().min(1).max(100),
  }),
  z.strictObject({
    do: z.literal("update-skill"),
    name: ItemName,
    commit: Commit,
  }),
])
export type BagChange = z.infer<typeof Change>

type Outcome =
  | {
      status: "done"
      seq: number
      before: number
      created: boolean
      /** The names of the Pro packs that Free did not bring back. */
      leftOut: string[]
    }
  /** Nothing is changed yet: it would take these packs out for good. */
  | { status: "confirm"; packs: string[] }
  | {
      status: "refused"
      reason:
        | ErrorCode
        | "moved"
        | "nothing_to_undo"
        | "invalid"
        | skills.SkillRefusalReason
      /** What is wrong with what the person wrote, in words for them. */
      message?: string
    }

/** The version that a page shows. 0 is a bag that never held anything. */
const SeenSeq = z.int().nonnegative()

/**
 * Changes a bag on the website. `seenSeq` is the version the person looks at,
 * `confirmed` that they agreed to lose what `confirm` named.
 */
export const changeBag = createServerFn({ method: "POST" })
  .validator(
    z.strictObject({
      bagId: BagId,
      seenSeq: SeenSeq,
      change: Change,
      confirmed: z.boolean(),
    })
  )
  .handler(
    hideFaults(async ({ data }): Promise<Outcome> => {
      const accountId = await signedInAccount()
      try {
        return await applyChange(accountId, data)
      } catch (error) {
        if (error instanceof bagEdits.EditRefused) {
          const { message } = error
          return { status: "refused", reason: "invalid", message }
        }
        if (error instanceof skills.SkillRefusal) {
          return { status: "refused", reason: error.reason }
        }
        if (!(error instanceof ServiceError)) throw error
        // The bag moved on between the look at its head and the change.
        const reason = error.code === "conflict" ? "moved" : error.code
        return { status: "refused", reason }
      }
    })
  )

async function applyChange(
  accountId: string,
  {
    bagId,
    seenSeq,
    change,
    confirmed,
  }: {
    bagId: string
    seenSeq: number
    change: BagChange
    confirmed: boolean
  }
): Promise<Outcome> {
  const { headSeq, target } = await bagView.undoTarget(accountId, bagId)
  // Nobody takes back a change they have not seen.
  if (headSeq !== seenSeq) return { status: "refused", reason: "moved" }
  const author = { accountId, machineId: null }
  const changeId = crypto.randomUUID()
  const edit = { accountId, bagId, changeId, seenSeq }
  // Numbers have no gaps, so this is the version that the change was made to.
  const done = (
    { seq, created }: { seq: number; created: boolean },
    leftOut: string[] = []
  ) => ({ status: "done", seq, before: seq - 1, created, leftOut }) as const
  const restoreWhole = async (seq: number): Promise<Outcome> => {
    if (!confirmed) {
      const lost = await versions.lostByRestore(accountId, bagId, seq)
      if (lost.length > 0) {
        return { status: "confirm", packs: await namesOf(lost) }
      }
    }
    const whole = { changeId, from: "version" } as const
    const answer = await versions.restore(author, bagId, seq, whole, seenSeq)
    return done(answer, await namesOf(answer.leftOut ?? []))
  }

  switch (change.do) {
    case "undo": {
      if (target.status !== "possible") {
        return { status: "refused", reason: "nothing_to_undo" }
      }
      return restoreWhole(target.seq)
    }
    case "restore":
      return restoreWhole(change.seq)
    case "restore-file": {
      const { seq, path, from } = change
      const one = { changeId, path, from }
      return done(await versions.restore(author, bagId, seq, one, seenSeq))
    }
    case "use-pack-version": {
      const { path } = change
      const push = {
        changeId,
        baseSeq: headSeq,
        changes: [{ path, op: "reset" as const }],
        message: `${bagView.PACK_VERSION_MESSAGE} ${path}`,
      }
      return done(await versions.push(author, bagId, push, seenSeq))
    }
    case "add-pack": {
      const { slug, pin } = change
      return done(
        await versions.addPack(author, bagId, { changeId, slug, pin })
      )
    }
    case "remove-pack":
      return done(
        await versions.removePack(author, bagId, change.slug, { changeId })
      )
    case "write":
      return done(await bagEdits.write(edit, change))
    case "switch-plugin":
      return done(await bagEdits.switchPlugin(edit, change))
    case "remove-file":
      return done(await bagEdits.removeFile(edit, change.path))
    case "remove-item":
      return done(await bagEdits.removeItem(edit, change.id))
    case "add-server":
      return done(await bagEdits.addServer(edit, change))
    case "update-server":
      return done(await bagEdits.updateServer(edit, change))
    case "add-skill":
      return done(await skills.addFromCatalogue(author, bagId, change, seenSeq))
    case "add-skill-from-address":
      return done(await skills.addFromAddress(author, bagId, change, seenSeq))
    case "update-skill":
      return done(
        await skills.updateFromCatalogue(author, bagId, change, seenSeq)
      )
  }
}

async function namesOf(slugs: string[]) {
  const names = await bagView.packNames(slugs)
  return slugs.map((slug) => names.get(slug) ?? slug)
}
