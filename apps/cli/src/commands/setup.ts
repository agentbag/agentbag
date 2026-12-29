import {
  AGENTS,
  type BagPart,
  CLI_NAME,
  DEFAULT_ORIGIN,
  PLUGIN_AGENTS,
  PRODUCT_NAME,
  parseBagPath,
} from "@agentbag/contract"
import { partOf } from "../adapters/adapter.ts"
import { backUpOwn } from "../adapters/folders.ts"
import { adapterFor, commonSources } from "../adapters/index.ts"
import { installSelf, startsSync } from "../adapters/own-hooks.ts"
import type { Place } from "../adapters/types.ts"
import { addHooks, followAgents, noteAdoption } from "../agent-choice.ts"
import { findChanges, type Scans, scanAll } from "../changes.ts"
import { choiceIn, choiceOf } from "../choice.ts"
import { AGENT_NAMES, detectAgents } from "../home.ts"
import { clean, type Io, UserError } from "../io.ts"
import { open, signedIn, withLock } from "../open.ts"
import {
  explainMemory,
  explainPlugins,
  followParts,
  forgetLocal,
  partList,
  setPartsOff,
} from "../part-choice.ts"
import {
  type Config,
  forgetVersion,
  LEFT_SERVER,
  type Lock,
  type Note,
  partsOffIn,
  startAnew,
} from "../state.ts"
import { type Machine, sync, unique } from "../sync.ts"
import { checkOrigin, signIn } from "./login.ts"
import { printNotes, runStep, showNotes, summary } from "./sync.ts"

export type SetupOptions = {
  bag?: string | undefined
  yes?: boolean | undefined
  memory?: boolean | undefined
  "no-memory"?: boolean | undefined
  plugins?: boolean | undefined
  "no-plugins"?: boolean | undefined
  server?: string | undefined
}

export async function setupCommand(
  io: Io,
  options: SetupOptions
): Promise<number> {
  if (options.memory && options["no-memory"])
    throw new UserError("Use either --memory or --no-memory.")
  if (options.plugins && options["no-plugins"])
    throw new UserError("Use either --plugins or --no-plugins.")
  return (await withLock(io, (lock) => setup(io, options, lock))) ?? 1
}

async function setup(
  io: Io,
  options: SetupOptions,
  lock: Lock
): Promise<number> {
  const opened = await open(io)
  const { place, config } = opened
  const { ledger, state } = place
  const agents = await detectAgents(place.home)
  if (agents.length === 0)
    throw new UserError(
      `No coding agent was found in ${place.home.root}. Known are: ${Object.values(AGENT_NAMES).join(", ")}.`
    )

  const origin = options.server ? checkOrigin(options.server) : config.origin
  let { credential } = opened
  if (!credential || credential.origin !== origin)
    credential = await signIn(io, opened, origin)
  const client = signedIn(io, { place, config, credential })
  const [me, { bags }] = await Promise.all([client.me(), client.listBags()])
  const onServer = choiceIn(me.machine)
  const knowsPlugins =
    onServer.partsOff !== undefined && !onServer.unknown.includes("plugins")
  if (options.plugins && !knowsPlugins)
    throw new UserError(
      "This server cannot hold plugins yet. Run setup without --plugins."
    )
  if (me.limits.maxFileBytes)
    config.maxFileBytes = place.maxFileBytes = me.limits.maxFileBytes

  const wanted = options.bag
  const bag = wanted
    ? bags.find(({ slug, name }) => slug === wanted || name === wanted)
    : (bags.find(({ id }) => id === config.bag?.id) ??
      bags.find(({ id }) => id === me.machine.bagId) ??
      bags[0])
  if (!bag) {
    const names = bags.map(({ slug }) => clean(slug)).join(", ")
    throw new UserError(`There is no such bag. Yours: ${names || "none"}.`)
  }

  // On another account nothing that was chosen for the old one counts.
  const isSameAccount = bags.some(({ id }) => id === config.bag?.id)
  if (!isSameAccount)
    Object.assign(config, { followed: null, keepsChoice: false })
  const chosen =
    config.consent && isSameAccount
      ? await choiceOf({ place, config, client, lock })
      : onServer

  const consent: NonNullable<Config["consent"]> = { agents: {}, memory: false }
  for (const agent of agents) consent.agents[agent] = place.home.agents[agent]
  // A choice made for this machine outlasts another setup.
  const off = chosen.agentsOff ?? config.off
  const on = agents.filter((agent) => !off.includes(agent))

  // Only the machine knows of a yes that is older than the choice on the server.
  const isAgreed = config.partsOff === null && config.consent?.memory === true
  let isAsked = options.memory === true || options["no-memory"] === true
  let memory = isAsked
    ? options.memory === true
    : isAgreed || !(chosen.partsOff ?? partsOffIn(config)).includes("memory")
  let isPluginsAsked =
    options.plugins === true || options["no-plugins"] === true
  let plugins = isPluginsAsked
    ? options.plugins === true
    : knowsPlugins && chosen.partsOff?.includes("plugins") === false
  const others = (chosen.partsOff ?? partsOffIn(config)).filter(
    (part) => part !== "memory" && part !== "plugins"
  )
  const partsOff = () => [
    ...others,
    ...(memory ? [] : ["memory"]),
    ...(plugins ? [] : ["plugins"]),
  ]

  const hasLeft = ledger.bagId === LEFT_SERVER
  const isSwitch = ledger.bagId !== null && ledger.bagId !== bag.id
  // What is here belongs to the old bag. A bag that has files replaces them;
  // an empty one is filled with them.
  const replaces = isSwitch && bag.seq > 0

  const look = () => {
    const preview: Place = {
      ...place,
      isSetup: true,
      partsOff: partsOff(),
      peers: on,
    }
    const adapters = on.map((agent) => adapterFor(preview, agent))
    return scanAll(adapters, commonSources(preview))
  }
  const where = origin === DEFAULT_ORIGIN ? "" : origin
  let scans = await look()
  io.out(
    `${PRODUCT_NAME} will keep this in sync with your bag "${clean(bag.name)}"${where && ` on ${where}`},`
  )
  io.out("from now on and without asking again:")
  describe(io, scans)
  for (const agent of agents)
    if (off.includes(agent))
      io.out(
        `${AGENT_NAMES[agent]} is switched off here and stays as it is. To use it: ${CLI_NAME} agents on ${agent}`
      )
  const offHere = partList(others)
  if (offHere)
    io.out(
      `Switched off here: ${offHere}. To change that: ${CLI_NAME} parts on <part>`
    )
  const canAsk = !options.yes && io.isTerminal
  /** After a yes, what of this part is here. */
  const lookAgain = async (part: BagPart, nothing: string) => {
    scans = await look()
    const found = new Map([...scans].filter(([id]) => partOf(id) === part))
    io.out(found.size > 0 ? "This will sync too:" : nothing)
    describe(io, found)
  }
  if (!memory && on.includes("claude")) {
    if (canAsk && !isAsked && !config.isMemoryAsked) {
      explainMemory(io)
      const answer = await io.ask("Keep Claude Code's memory in it too? [y/N] ")
      isAsked = answer !== null
      memory = isYes(answer)
      if (memory)
        await lookAgain(
          "memory",
          "No project here has any yet. It will sync once there is some."
        )
    } else
      io.out("Claude Code's memory stays here. Add --memory to sync it too.")
  }
  if (
    !plugins &&
    knowsPlugins &&
    PLUGIN_AGENTS.some((agent) => on.includes(agent))
  ) {
    if (canAsk && !isPluginsAsked && !config.isPluginsAsked) {
      explainPlugins(io)
      const answer = await io.ask("Keep your plugins in sync too? [y/N] ")
      isPluginsAsked = answer !== null
      plugins = isYes(answer)
      if (plugins) await lookAgain("plugins", "No agent here has any yet.")
    } else
      io.out(
        "Plugins stay as they are here. Add --plugins to sync the list of them too."
      )
  }
  if (replaces)
    io.out(
      `The files of your other bag are replaced by those of "${clean(bag.name)}".`
    )
  const notes = [...scans.values()].flatMap(({ scan }) => scan.notes)
  // All that is listed here is synced after the answer.
  const { held } = findChanges({ ...ledger, local: {} }, scans)
  const shown = unique([...notes, ...held])
  printNotes(io, shown)

  const problems: Note[] = []
  if (!options.yes) {
    const answer = await io.ask(
      `Start syncing${where && ` with ${where}`}? [Y/n] `
    )
    if (answer === null)
      throw new UserError("Nobody can answer here. Run setup with --yes.")
    if (!/^(?:y|yes)?$/i.test(answer.trim())) {
      io.out("Nothing was sent.")
      if (hasLeft)
        io.out(`Nothing syncs here until a yes to ${CLI_NAME} setup.`)
      return 1
    }
  }

  if (isSwitch) {
    // What the website says is off is not sent to the old bag either. Nothing
    // is sent to a server that was left.
    const partsToFollow = chosen.partsOff?.filter(
      (part) =>
        !(part === "memory" && (hasLeft ? memory : isAgreed)) &&
        !(part === "plugins" && hasLeft && plugins)
    )
    const machine = { place, config, client, lock }
    problems.push(...(await followParts(machine, partsToFollow)))
    problems.push(...(await followAgents(machine, chosen.agentsOff)))
    await leaveBag(machine, replaces)
  }
  config.consent = consent
  config.bag = { id: bag.id, name: bag.name, slug: bag.slug }
  config.off = off
  if (isAsked) config.isMemoryAsked = true
  if (isPluginsAsked) config.isPluginsAsked = true
  if (onServer.partsOff) {
    if (onServer.partsOff.includes("memory") === memory)
      await client.updateMachine({
        partChoice: { part: "memory", on: memory },
      })
    if (knowsPlugins && onServer.partsOff.includes("plugins") === plugins)
      await client.updateMachine({
        partChoice: { part: "plugins", on: plugins },
      })
    setPartsOff({ place, config }, partsOff())
  } else {
    consent.memory = memory
    config.partsOff = null
    place.partsOff = partsOffIn(config)
  }
  ledger.local = forgetLocal(place, scans.keys())
  if (!others.includes("instructions"))
    for (const agent of on) await noteAdoption(place, agent)
  await state.saveLedger(ledger)
  await state.saveConfig(config)
  if (me.machine.bagId !== bag.id) await client.updateMachine({ bagId: bag.id })

  await installSelf(place)
  for (const agent of on) problems.push(...(await addHooks(place, agent)))

  const machine = { place, config, client, lock }
  const result = await runStep(machine, replaces ? "pull" : "sync")
  await state.saveConfig(config)
  io.out(summary(result))
  // The server may hold back more than was shown above.
  const more = unique([...shown, ...result.notes]).slice(shown.length)
  await showNotes(io, state, [
    ...problems,
    ...more.filter(({ kind }) => kind !== "skipped"),
  ])
  if (on.includes("codex"))
    io.out("Codex asks once to trust the sync hook: open /hooks in Codex.")
  const silent = on.filter((agent) => !startsSync(place, agent))
  if (silent.length > 0)
    io.out(
      `No session hook is written for ${silent.map((agent) => AGENT_NAMES[agent]).join(", ")}. New changes arrive with a session of another agent or with: ${CLI_NAME} sync`
    )
  io.out(`This machine is set up. See ${CLI_NAME} status.`)
  return 0
}

/** Sends the last edits to the old bag before the machine follows another. */
async function leaveBag(machine: Machine, replaces: boolean): Promise<void> {
  const { place, config } = machine
  const { ledger, state } = place
  if (config.bag && config.consent && config.bag.id === ledger.bagId) {
    await sync(machine)
    // On the other bag they could not be sent any more.
    if (await state.pending())
      throw new UserError(
        `Changes for "${clean(config.bag.name)}" have not been sent yet. Try again later.`
      )
  }
  // The bag that comes would remove the only copy of them on this machine.
  if (replaces)
    for (const id of Object.keys(ledger.sources)) await backUpOwn(place, id)
  ledger.bagId = null
  if (replaces) forgetVersion(ledger)
  else startAnew(ledger)
  await state.saveLedger(ledger)
}

const KINDS = [
  ["skill", "skills"],
  ["instructions", "instructions"],
  ["pack-instructions", "pack instructions"],
  ["mcp", "MCP servers"],
  ["hook", "hooks"],
  ["hook-script", "hook scripts"],
  ["memory", "memory"],
  ["plugin", "plugins"],
] as const

const isYes = (answer: string | null) =>
  /^(?:y|yes)$/i.test(answer?.trim() ?? "")

function describe(io: Io, scans: Scans): void {
  for (const { source, scan } of scans.values()) {
    const found = [...scan.found.values()]
    const size = found.reduce((sum, { bytes }) => sum + bytes.length, 0)
    const groups = KINDS.flatMap(([kind, title]) => {
      const names = new Set<string>()
      for (const { path, key } of found) {
        const known = parseBagPath(path)
        if (known?.kind !== kind) continue
        // The agent's own name for it, and not the one of its file.
        const isNamed =
          (kind === "mcp" || kind === "plugin") && key !== undefined
        names.add(
          isNamed ? key : kind === "hook-script" ? known.rest : known.name
        )
      }
      if (names.size === 0) return []
      return [`${names.size} ${title}: ${[...names].map(clean).join(", ")}`]
    })
    const agent = AGENTS.find((each) => each === source.agent)
    const title = agent ? `${AGENT_NAMES[agent]}, ` : ""
    io.out(`  ${title}${clean(source.label)}`)
    for (const group of groups) io.out(`    ${group}`)
    io.out(
      found.length > 0
        ? `    ${found.length} files, ${kilobytes(size)}`
        : "    nothing yet"
    )
  }
}

function kilobytes(size: number): string {
  return size < 1024 ? `${size} bytes` : `${(size / 1024).toFixed(1)} KB`
}
