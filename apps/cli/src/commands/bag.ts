import { randomUUID } from "node:crypto"
import { ItemName } from "@agentbag/contract"
import type { Client } from "../client.ts"
import { clean, type Io, UserError } from "../io.ts"
import { withMachine } from "../open.ts"
import type { Machine } from "../sync.ts"
import { runStep, showNotes, summary } from "./sync.ts"

function bagOf({ config }: Machine): string {
  if (!config.bag) throw new UserError("This machine has no bag.")
  return config.bag.id
}

/** Changes the bag on the server, then brings the result here. */
async function changeBag(
  io: Io,
  change: (machine: Machine) => Promise<string>
): Promise<number> {
  await withMachine(io, async (machine) => {
    // Edits made here go first, so that they are in the history.
    await runStep(machine, "sync")
    const message = await change(machine)
    const result = await runStep(machine, "pull")
    io.out(message)
    io.out(summary(result))
    await showNotes(io, machine.place.state, result.notes)
  })
  return 0
}

export function undoCommand(io: Io): Promise<number> {
  return changeBag(io, async (machine) => {
    const { client } = machine
    const bagId = bagOf(machine)
    const { versions } = await client.listVersions(bagId, { limit: 1 })
    const [head] = versions
    const target = head && (await versionToRestore(machine, head))
    if (!head || !target) throw new UserError("There is nothing to undo.")
    const changeId = randomUUID()
    const { seq } = await client.restore(bagId, target, { changeId })
    return seq === head.seq
      ? "Nothing changed: the bag already has that content."
      : `Undone. The bag is as it was in version ${target}.`
  })
}

type Version = Awaited<ReturnType<Client["listVersions"]>>["versions"][number]

/** The newest earlier version with other content than the head. */
async function versionToRestore(
  machine: Machine,
  head: Version
): Promise<number | null> {
  // After an undo, further back than the version it restored.
  const isUndo = head.kind === "undo" && head.restoredSeq !== null
  let before = (isUndo ? head.restoredSeq : null) ?? head.seq
  while (before > 1) {
    const page = await machine.client.listVersions(bagOf(machine), { before })
    // A page may be short; only one without an older version is the end.
    const older = page.versions.filter(({ seq }) => seq < before)
    if (older.length === 0) return null
    older.sort((a, b) => b.seq - a.seq)
    const target = older.find(({ tag }) => tag !== head.tag)
    if (target) return target.seq
    before = older.at(-1)?.seq ?? 0
  }
  return null
}

export async function packCommand(io: Io, args: string[]): Promise<number> {
  const [action, slug] = args
  if (action === "list") return listPacks(io)
  if ((action !== "add" && action !== "remove") || !slug)
    throw new UserError("Use: pack add <name>, pack remove <name>, pack list")
  if (!ItemName.safeParse(slug).success)
    throw new UserError(`"${clean(slug)}" is not the name of a pack.`)
  return changeBag(io, async (machine) => {
    const bagId = bagOf(machine)
    const changeId = randomUUID()
    if (action === "add")
      await machine.client.addPack(bagId, { changeId, slug })
    else await machine.client.removePack(bagId, slug, { changeId })
    return action === "add" ? `Added ${slug}.` : `Removed ${slug}.`
  })
}

async function listPacks(io: Io): Promise<number> {
  await withMachine(io, async (machine) => {
    const { client } = machine
    const [{ packs }, { packs: own }] = await Promise.all([
      client.listPacks(),
      client.resolved(bagOf(machine)),
    ])
    const versions = new Map(own.map((pack) => [pack.slug, pack.version]))
    if (packs.length === 0) io.out("There are no packs yet.")
    for (const { slug, summary: about, tier, latestVersion } of packs) {
      const version = versions.get(slug)
      const state = version
        ? `in your bag, ${version}`
        : `${tier}, ${latestVersion}`
      io.out(`${clean(slug)} (${clean(state)}): ${clean(about)}`)
    }
  })
  return 0
}
