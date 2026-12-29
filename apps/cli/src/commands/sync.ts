import { CLI_NAME } from "@agentbag/contract"
import { installSelf, ownHookRefusal } from "../adapters/own-hooks.ts"
import { activeAgents, reportAgents } from "../agent-choice.ts"
import {
  type Choice,
  choiceOf,
  followChoice,
  isSyncDue,
  tellChoice,
} from "../choice.ts"
import { ApiFailure } from "../client.ts"
import { AGENT_NAMES } from "../home.ts"
import { clean, type Io, messageOf } from "../io.ts"
import { withMachine } from "../open.ts"
import { reportParts } from "../part-choice.ts"
import type { LastSync, Note, State } from "../state.ts"
import {
  type Machine,
  pull,
  push,
  type SyncResult,
  sync,
  unique,
} from "../sync.ts"

export type SyncStep = "sync" | "push" | "pull"

const STEPS: Record<
  SyncStep,
  (machine: Machine, choice: Choice) => Promise<SyncResult>
> = {
  sync,
  push: async (machine, { agentsOff = [], partsOff = [] }) => {
    // It changes nothing here, so what was written for an agent or a part that
    // was switched off stays until the next sync. It is no longer read.
    const { config, place } = machine
    const off = {
      agents: [...config.off, ...agentsOff],
      parts: [...place.partsOff, ...partsOff],
    }
    return { ...(await push(machine, off)), written: 0, removed: 0 }
  },
  pull,
}

/** One run, with its result kept for `status`. */
export async function runStep(
  machine: Machine,
  step: SyncStep
): Promise<SyncResult> {
  const { place, client, config } = machine
  const { io, state } = place
  const at = new Date(io.now()).toISOString()
  const save = (result: Omit<LastSync, "at">) =>
    state.saveLastSync({ at, ...result })
  try {
    const choice = await choiceOf(machine)
    const isPush = step === "push"
    const followed = isPush ? [] : await followChoice(machine, choice)
    const result = await STEPS[step](machine, choice)
    if (choice.isOwn || config.keepsChoice) await tellChoice(machine)
    const wentBack = await state.wentBack()
    result.notes = unique([
      ...(wentBack ? [wentBack] : []),
      ...followed,
      ...activeAgents(config).flatMap((agent): Note[] => {
        const why = ownHookRefusal(place, agent)
        const what = `Session hooks for ${AGENT_NAMES[agent]}`
        return why ? [{ kind: "skipped", what, why }] : []
      }),
      ...result.notes,
    ])
    if (!isPush) {
      const { agents, agentReports } = await reportAgents(place, config)
      const { id } = await client.updateMachine({
        agents,
        cliVersion: io.version,
        ...(choice.agentsOff ? { agentReports } : {}),
        ...(choice.partsOff ? { partReports: reportParts(machine) } : {}),
      })
      config.followed = id
    }
    // A push does not look at what the last pull left as it is.
    const kept = !isPush ? [] : ((await state.lastSync())?.notes ?? [])
    const notes = unique([
      ...result.notes,
      ...kept.filter(({ kind }) => kind === "kept"),
    ])
    await save({ ok: true, message: summary(result), notes })
    return result
  } catch (error) {
    await save({ ok: false, message: explain(error), notes: [] })
    throw error
  } finally {
    config.latestVersion = client.latestVersion ?? config.latestVersion
  }
}

export function summary({ sent, written, removed }: SyncResult): string {
  const parts = [
    ...(sent > 0 ? [`${sent} sent`] : []),
    ...(written > 0 ? [`${written} received`] : []),
    ...(removed > 0 ? [`${removed} removed`] : []),
  ]
  return parts.length > 0 ? `Synced: ${parts.join(", ")}.` : "Up to date."
}

/** An error in the user's words. */
export function explain(error: unknown): string {
  if (!(error instanceof ApiFailure)) return clean(messageOf(error))
  if (error.code === "unauthorized")
    return `This machine was signed out. Run: ${CLI_NAME} login`
  return clean(error.message)
}

const TITLES: Record<Note["kind"], string> = {
  restored: "Restored server",
  stopped: "Stopped",
  held: "Not sent",
  kept: "Left as it is here",
  skipped: "Not synced",
}

export function printNotes(io: Io, notes: Note[]): void {
  for (const kind of [
    "restored",
    "stopped",
    "held",
    "kept",
    "skipped",
  ] as const) {
    const some = notes.filter((note) => note.kind === kind)
    if (some.length === 0) continue
    io.out(`${TITLES[kind]}:`)
    for (const { what, why } of some) io.out(`  ${clean(what)}: ${clean(why)}`)
  }
}

/** Prints them, and what is said once only is not kept for the next time. */
export async function showNotes(
  io: Io,
  state: State,
  notes: Note[]
): Promise<void> {
  printNotes(io, notes)
  if (notes.some(({ kind }) => kind === "restored"))
    await state.removeWentBack()
}

/**
 * Before the user chooses about this machine: when the server went back, it
 * gets what it lacks first, and the choices made before this one.
 */
export async function catchUp(io: Io, machine: Machine): Promise<void> {
  if (!(await isSyncDue(machine))) return
  const { notes } = await runStep(machine, "sync")
  await showNotes(io, machine.place.state, notes)
}

export async function syncCommand(io: Io, step: SyncStep): Promise<number> {
  const result = await withMachine(
    io,
    async (machine) => {
      await installSelf(machine.place)
      const done = await runStep(machine, step)
      io.out(summary(done))
      await showNotes(io, machine.place.state, done.notes)
      return done
    },
    "join"
  )
  if (!result) io.out("Another sync was running and has finished.")
  return 0
}
