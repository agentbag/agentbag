import {
  AGENTS,
  CLI_NAME,
  DEFAULT_ORIGIN,
  PRODUCT_NAME,
} from "@agentbag/contract"
import { activeAdapters, commonSources } from "../adapters/index.ts"
import { startsSync } from "../adapters/own-hooks.ts"
import { findChanges, scanAll } from "../changes.ts"
import { AGENT_NAMES, detectAgents } from "../home.ts"
import { clean, type Io } from "../io.ts"
import { open } from "../open.ts"
import { partList } from "../part-choice.ts"
import { activeConsent } from "../state.ts"
import { unique } from "../sync.ts"
import { describe } from "./skill-updates.ts"
import { showNotes } from "./sync.ts"

/** Reads only this machine, so it works without a connection. */
export async function statusCommand(io: Io): Promise<number> {
  const { place, config, credential } = await open(io)
  const detected = await detectAgents(place.home)
  io.out(`${PRODUCT_NAME} ${io.version}`)
  if (!config.consent || !config.bag) {
    const names = detected.map((agent) => AGENT_NAMES[agent])
    io.out("This machine is not set up.")
    io.out(`Found: ${names.join(", ") || "no agent"}.`)
    io.out(`Run: ${CLI_NAME} setup`)
    return 0
  }
  const isOurs = !credential || credential.origin === DEFAULT_ORIGIN
  if (!isOurs) io.out(`Server: ${clean(credential.origin)}`)
  io.out(
    credential
      ? `Signed in as ${clean(credential.email)}.`
      : `Signed out. Run: ${CLI_NAME} login`
  )
  const { seq } = place.ledger
  io.out(`Bag: ${clean(config.bag.name)}, version ${seq}.`)

  const adapters = await activeAdapters(place, activeConsent(config))
  const active = adapters.map(({ agent }) => agent)
  for (const agent of AGENTS) {
    const folder = place.home.agents[agent]
    if (active.includes(agent)) io.out(`${AGENT_NAMES[agent]}: ${folder}`)
    else if (config.off.includes(agent) && config.consent.agents[agent])
      io.out(
        `${AGENT_NAMES[agent]}: switched off here. To use it: ${CLI_NAME} agents on ${agent}`
      )
    else if (detected.includes(agent))
      io.out(
        `${AGENT_NAMES[agent]}: ${folder} is not synced. Run ${CLI_NAME} setup to add it.`
      )
    else if (config.consent.agents[agent])
      io.out(`${AGENT_NAMES[agent]}: not found, so nothing of it is synced.`)
  }

  const off = partList(place.partsOff)
  if (off)
    io.out(
      `Not synced on this machine: ${off}. To change that: ${CLI_NAME} parts on <part>`
    )

  if (!active.some((agent) => startsSync(place, agent)))
    io.out(
      `No agent that starts a sync is on, so nothing syncs by itself. Run: ${CLI_NAME} sync`
    )

  const last = await place.state.lastSync()
  if (last)
    io.out(
      `Last sync: ${last.at.slice(0, 16).replace("T", " ")} UTC. ${last.message}`
    )
  const scans = await scanAll(adapters, commonSources(place))
  const { groups, held } = findChanges(place.ledger, scans)
  const paths = new Set(
    groups.flatMap(({ changes }) => changes.map(({ path }) => path))
  )
  if (paths.size > 0) {
    io.out("Changed here since then:")
    for (const path of paths) io.out(`  ${clean(path)}`)
  }
  const notes = [...scans.values()].flatMap(({ scan }) => scan.notes)
  for (const line of await describe(io, place.state, config)) io.out(line)
  const wentBack = await place.state.wentBack()
  await showNotes(
    io,
    place.state,
    unique([
      ...(wentBack ? [wentBack] : []),
      ...(last?.notes ?? []),
      ...held,
      ...notes,
    ])
  )
  if (config.latestVersion && config.latestVersion !== io.version)
    io.out(`Version ${clean(config.latestVersion)} is available.`)
  return 0
}
