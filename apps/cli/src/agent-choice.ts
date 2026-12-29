import { readdir } from "node:fs/promises"
import { isAbsolute, join, relative } from "node:path"
import {
  AGENTS,
  type Agent,
  type AgentReport,
  sameEntry,
} from "@agentbag/contract"
import { unnamedMemory } from "./adapters/apply.ts"
import { activeAdapters, adapterFor } from "./adapters/index.ts"
import { INSTRUCTIONS_FILE, isAdopted } from "./adapters/instructions.ts"
import { installOwnHooks } from "./adapters/own-hooks.ts"
import { readText } from "./adapters/settings.ts"
import type { Place, Source } from "./adapters/types.ts"
import { isFolder, lookAt, readIfThere, sha256 } from "./disk.ts"
import { AGENT_NAMES, detectAgents } from "./home.ts"
import { messageOf } from "./io.ts"
import { activeConsent, type Config, type Note, State } from "./state.ts"
import type { Machine } from "./sync.ts"
import { takeBackFrom } from "./uninstall.ts"

/**
 * Does what the user chose about the agents of this machine, here or on the
 * website: one that was switched off gets back what it had, and one that was
 * switched on is synced again. The list is not there on a server from before
 * the choice.
 */
export async function followAgents(
  machine: Machine,
  agentsOff: string[] | undefined
): Promise<Note[]> {
  const { place, config } = machine
  const notes: Note[] = []
  for (const agent of AGENTS) {
    if (!agentsOff || !config.consent?.agents[agent]) continue
    const isOff = config.off.includes(agent)
    if (agentsOff.includes(agent)) {
      if (!isOff) config.off = [...config.off, agent]
    } else if (isOff && (await isHere(place, config, agent))) {
      await keepLocal(place, config, agent)
      notes.push(...(await addHooks(place, agent)))
      config.off = config.off.filter((each) => each !== agent)
    } else continue
    // Before the first file is removed: no later run may take that for deletes.
    await place.state.saveConfig(config)
  }
  for (const agent of AGENTS)
    if (config.off.includes(agent)) notes.push(...(await leave(machine, agent)))
  return notes
}

async function isHere(place: Place, { consent }: Config, agent: Agent) {
  const folder = place.home.agents[agent]
  return (
    consent?.agents[agent] === folder &&
    (await adapterFor(place, agent).detect())
  )
}

/**
 * Nobody is asked when an agent is switched on, so nothing that is in its
 * places leaves the machine. What the bag has already is known there, and so
 * are the instructions that came back when the agent was switched off.
 */
async function keepLocal(
  place: Place,
  config: Config,
  agent: Agent
): Promise<void> {
  await adoptHandedBack(place, agent)
  const inUse = new Set<string>()
  for (const other of activeAgents(config))
    for (const id of await placesOf(place, other)) inUse.add(id)
  for (const source of await adapterFor(place, agent).sources())
    if (!inUse.has(source.id)) await noteLocal(place, source)
  if (agent === "claude") await noteUnnamedMemory(place)
  await place.state.saveLedger(place.ledger)
}

/** Takes the instructions into the block again that came out of it. */
export async function adoptHandedBack(
  place: Place,
  agent: Agent
): Promise<void> {
  const { ledger } = place
  delete ledger.adopt[agent]
  const text = await readInstructions(place, agent)
  if (text !== null && ledger.handedBack[agent] === sha256(text))
    ledger.adopt[agent] = sha256(text)
}

/** Notes what a place holds that the bag does not, so that it is not sent. */
export async function noteLocal(
  { ledger }: Place,
  source: Source
): Promise<void> {
  const { id } = source
  if (ledger.sources[id]) return
  const { found, isThere, notes, passedOver = [] } = await source.scan()
  const names = new Set<string>(passedOver)
  for (const { path, entry } of found.values()) {
    const bag = ledger.files[path]?.entry
    if (bag && sameEntry(bag, entry)) continue
    const skill = /^skills\/[^/]+\//.exec(path)?.[0]
    const isNew =
      skill && !Object.keys(ledger.files).some((each) => each.startsWith(skill))
    names.add(isNew ? skill : path)
  }
  // It could not be read, so nobody knows what is in it.
  if (!isThere && notes.length > 0 && !id.startsWith("instructions:"))
    names.add("")
  ledger.local[id] = [...names]
}

/**
 * The same for the memory of projects that the bag has no name for yet. They
 * get one with a remote address, which may come later.
 */
export async function noteUnnamedMemory(place: Place): Promise<void> {
  const { ledger, home, partsOff } = place
  if (partsOff.includes("memory")) return
  const named = [...Object.keys(ledger.local), ...Object.keys(ledger.sources)]
  const known = new Set(named.map(unnamedMemory))
  const projects = join(home.agents.claude, "projects")
  for (const name of await readdir(projects).catch(() => [])) {
    const folder = join(projects, name, "memory")
    const id = `memory::${folder}`
    if (!known.has(id) && (await isFolder(folder))) ledger.local[id] = [""]
  }
}

async function readInstructions(place: Place, agent: Agent) {
  const name = INSTRUCTIONS_FILE[agent]
  if (!name) return null
  const file = join(place.home.agents[agent], name)
  return readText(file).catch(() => null)
}

/** Remembers the text that moves into the block, in case this is cut off. */
export async function noteAdoption(place: Place, agent: Agent): Promise<void> {
  const text = await readInstructions(place, agent)
  if (text !== null && isAdopted({ ...place, isSetup: true }, agent, text))
    place.ledger.adopt[agent] = sha256(text)
}

/** Adds our session hooks to an agent. */
export async function addHooks(place: Place, agent: Agent): Promise<Note[]> {
  const { io, state, ledger } = place
  try {
    await installOwnHooks(place, agent)
    ledger.writtenAt[agent] ??= new Date(io.now()).toISOString()
    return []
  } catch (error) {
    const what = `Session hooks for ${AGENT_NAMES[agent]}`
    return [{ kind: "skipped", what, why: messageOf(error) }]
  } finally {
    await state.saveLedger(ledger)
  }
}

/**
 * The places that an agent reads, by their ids in the ledger. Not those of
 * memory: no two agents share one, and finding them means a look into the
 * user's projects.
 */
async function placesOf(place: Place, agent: Agent): Promise<string[]> {
  const all = { ...place, partsOff: ["memory"] }
  const sources = await adapterFor(all, agent).sources()
  return sources.map(({ id }) => id)
}

/** The agents that stay on and read a folder that this one reads too. */
export async function sharedWith(
  place: Place,
  config: Config,
  agent: Agent
): Promise<Agent[]> {
  const own = await placesOf(place, agent)
  const sharing: Agent[] = []
  for (const other of activeAgents(config)) {
    if (other === agent) continue
    const places = await placesOf(place, other)
    if (places.some((id) => own.includes(id))) sharing.push(other)
  }
  return sharing
}

export const activeAgents = (config: Config): Agent[] =>
  AGENTS.filter((agent) => activeConsent(config)?.agents[agent])

/**
 * Takes back what was written for one agent, as `uninstall` does for all. What
 * another agent still reads stays.
 */
async function leave(machine: Machine, agent: Agent): Promise<Note[]> {
  const { place, config } = machine
  const { ledger, home } = place
  const others = new Set<string>()
  for (const other of activeAgents(config))
    for (const id of await placesOf(place, other)) others.add(id)
  const own = await placesOf(place, agent)
  const root = home.agents[agent]
  const isOwn = (id: string) => {
    const [, kind, name, path = ""] = /^(\w+):([^:]*):(.+)$/s.exec(id) ?? []
    if (others.has(id) || kind === "scripts") return false
    const isFolder = kind === "skills" || kind === "memory"
    return (
      own.includes(id) || (isFolder ? isInside(root, path) : name === agent)
    )
  }
  // Antigravity's folder is in the one of Gemini CLI.
  const isNested = (path: string) =>
    Object.values(home.agents).some(
      (other) => isInside(root, other) && isInside(other, path)
    )
  const ownHooks = ledger.ownHooks[agent]
  return takeOut(machine, {
    isOwn,
    agent,
    isOwnFile: (path) =>
      path === ownHooks || (isInside(root, path) && !isNested(path)),
  })
}

/**
 * Takes back what was written in some of the places, and all that is ours in an
 * agent when one is named. Nothing of it is taken for a delete.
 */
export async function takeOut(
  { place, lock }: Machine,
  {
    isOwn,
    agent,
    isOwnFile = () => false,
  }: {
    isOwn: (id: string) => boolean
    agent?: Agent
    isOwnFile?: (path: string) => boolean
  }
): Promise<Note[]> {
  const { state, ledger } = place
  const { sources, uninstalling, replaced } = ledger
  const written = [...Object.keys(sources), ...Object.keys(uninstalling)]
  if (!written.some(isOwn) && !(agent && ledger.ownHooks[agent])) return []
  const ids = [...new Set([...written, ...Object.keys(replaced)].filter(isOwn))]

  // The ledger forgets the files first. When this is cut off, what is still to
  // be taken back is known, and the next sync goes on with it.
  for (const id of ids) {
    const record = sources[id]
    if (record)
      uninstalling[id] = {
        ...record,
        items: { ...uninstalling[id]?.items, ...record.items },
      }
    delete sources[id]
    delete ledger.pushed[id]
  }
  if (agent) delete ledger.adopt[agent]
  for (const id of Object.keys(ledger.local).filter(isOwn))
    delete ledger.local[id]
  const files = ids.flatMap((id) => {
    const [, kind = "", name, path = ""] =
      /^(instructions|mcp|hooks|plugins):([^:]*):(.+)$/s.exec(id) ?? []
    const owner = AGENTS.find((each) => each === name)
    return owner ? [{ kind, owner, path }] : []
  })
  const instructions = files.filter(({ kind }) => kind === "instructions")
  for (const { owner, path } of instructions) {
    delete ledger.adopt[owner]
    const name = ledger.moved[path]
    const moved =
      name && (await readIfThere(join(state.folder, ...name.split("/"))))
    if (moved) ledger.handedBack[owner] = sha256(moved)
  }
  await lock.check()
  await state.saveLedger(ledger)

  const backups = Object.keys(ledger.backups).filter(
    (path) => files.some((file) => file.path === path) || isOwnFile(path)
  )
  // It reads the records as those of an uninstall, and saves the real ledger.
  const quiet = new State(state.folder)
  quiet.saveLedger = () => state.saveLedger(ledger)
  const view: Place = {
    ...place,
    state: quiet,
    ledger: { ...ledger, sources: pick(uninstalling, ids) },
  }
  const { left, isDone } = await takeBackFrom(view, {
    ids,
    agents: agent ? [agent] : [],
    backups,
  })

  if (isDone) {
    for (const id of ids) delete uninstalling[id]
    if (agent) {
      delete ledger.ownHooks[agent]
      delete ledger.writtenAt[agent]
    }
    // Copies that are back in their place. The others stay for `uninstall`.
    for (const id of ids) {
      const copies = Object.entries(replaced[id] ?? {})
      const kept: typeof copies = []
      for (const copy of copies)
        if (await state.hasBackup(copy[1])) kept.push(copy)
      if (kept.length > 0) replaced[id] = Object.fromEntries(kept)
      else delete replaced[id]
    }
    for (const path of backups) {
      const name = ledger.backups[path]
      // Without an old file: it stays known as ours as long as our session hook
      // or another part of the bag is still in it.
      const isInUse = !agent && name === null && (await lookAt(path)) !== null
      if (!isInUse && !(await state.hasBackup(name ?? undefined)))
        delete ledger.backups[path]
    }
    for (const { path } of instructions)
      if (!(await state.hasBackup(ledger.moved[path])))
        delete ledger.moved[path]
  }
  await lock.check()
  await state.saveLedger(ledger)
  return left.map((line) => {
    const [what = line, ...why] = line.split(": ")
    return { kind: "kept", what, why: why.join(": ") }
  })
}

function isInside(folder: string, path: string): boolean {
  const way = relative(folder, path)
  return way !== "" && !way.startsWith("..") && !isAbsolute(way)
}

function pick<T>(all: Record<string, T>, keys: string[]): Record<string, T> {
  return Object.fromEntries(
    Object.entries(all).filter(([key]) => keys.includes(key))
  )
}

/** What the server is told about the agents on this machine. */
export async function reportAgents(
  place: Place,
  config: Config
): Promise<{ agents: Agent[]; agentReports: AgentReport[] }> {
  const agents = await detectAgents(place.home)
  const adapters = await activeAdapters(place, activeConsent(config))
  const synced = adapters.map(({ agent }) => agent)
  const agentReports: AgentReport[] = []
  for (const agent of agents) {
    const writtenAt = place.ledger.writtenAt[agent]
    const isOff = config.off.includes(agent) && config.consent?.agents[agent]
    const shares = isOff ? await sharedWith(place, config, agent) : []
    agentReports.push({
      agent,
      state: synced.includes(agent) ? "synced" : isOff ? "off" : "new",
      ...(writtenAt ? { writtenAt } : {}),
      ...(shares.length > 0 ? { sharedWith: shares } : {}),
    })
  }
  return { agents, agentReports }
}
