import { stat } from "node:fs/promises"
import { join } from "node:path"
import {
  CLI_NAME,
  DEFAULT_ORIGIN,
  placeholdersIn,
  SKILL_UPDATE_AGENTS,
} from "@agentbag/contract"
import { activeAdapters } from "../adapters/index.ts"
import { hasOwnHooks } from "../adapters/own-hooks.ts"
import { lookAt } from "../disk.ts"
import { readyAgent } from "../headless.ts"
import { AGENT_NAMES } from "../home.ts"
import { clean, type Io, messageOf } from "../io.ts"
import { open, signedIn, withLock } from "../open.ts"
import { isOn, rememberSetting } from "../skill-updates.ts"
import { activeConsent } from "../state.ts"
import { explain } from "./sync.ts"

/** Looks for what stops the tool from working here. Changes nothing. */
export async function doctorCommand(io: Io): Promise<number> {
  const opened = await open(io)
  const { place, config } = opened
  let problems = 0
  let hasSkillUpdates = false
  const good = (text: string) => io.out(`ok       ${text}`)
  const bad = (text: string) => {
    problems++
    io.out(`problem  ${text}`)
  }

  good(`Node ${process.versions.node}, ${CLI_NAME} ${io.version}`)
  try {
    const me = await signedIn(io, opened).me()
    const { account, plan, machine } = me
    const setting =
      (await withLock(
        io,
        (lock) => rememberSetting(place.state, me, lock),
        "skip"
      )) ?? (await place.state.skillUpdates())
    hasSkillUpdates = isOn(setting)
    const origin = opened.credential?.origin ?? DEFAULT_ORIGIN
    // Only ours has plans: another server is somebody's own.
    const where =
      origin === DEFAULT_ORIGIN ? `plan ${clean(plan)}` : `server ${origin}`
    good(`signed in as ${clean(account.email)}, ${where}`)
    if (machine.readOnly) bad("this machine only receives on the current plan")
  } catch (error) {
    bad(explain(error))
  }
  if (io.platform !== "win32" && opened.credential) {
    const file = join(place.home.state, "credential.json")
    const { mode } = await stat(file)
    if (mode & 0o077) bad(`${file} can be read by others`)
  }
  if (!config.consent) {
    bad(`this machine is not set up. Run: ${CLI_NAME} setup`)
    return 1
  }

  const { node } = place.ledger
  if (node && !(await lookAt(node)))
    bad(
      `the session hooks start ${node}, which is gone. Run: ${CLI_NAME} setup`
    )

  for (const adapter of await activeAdapters(place, activeConsent(config))) {
    const name = AGENT_NAMES[adapter.agent]
    good(`${name}: ${adapter.root()}`)
    try {
      if (!(await hasOwnHooks(place, adapter.agent)))
        bad(`${name} has no sync hook. Run: ${CLI_NAME} setup`)
      const { sources } = await adapter.capture()
      for (const { notes } of sources.values())
        for (const { what, why } of notes)
          io.out(`note     ${clean(what)}: ${clean(why)}`)
    } catch (error) {
      bad(`${name}: ${messageOf(error)}`)
    }
    const updater = SKILL_UPDATE_AGENTS.find((each) => each === adapter.agent)
    if (hasSkillUpdates && updater) {
      const ready = await readyAgent(io, updater)
      if ("file" in ready) good(`${name} can improve skills after a session`)
      else io.out(`note     ${name} cannot improve skills: ${ready.why}`)
    }
    if (adapter.agent !== "codex") continue
    io.out("note     Codex runs the sync hook only once you trust it in /hooks")
    if (await lookAt(join(adapter.root(), "AGENTS.override.md")))
      bad("Codex reads AGENTS.override.md instead of our instructions")
  }

  for (const [path, { text }] of Object.entries(place.ledger.files)) {
    if (!path.startsWith("mcp/") || !text) continue
    if (place.partsOff.includes("mcp")) break
    const missing = placeholdersIn(text).filter((name) => !io.env[name])
    if (missing.length > 0)
      io.out(
        `note     ${path} uses ${missing.map(clean).join(", ")}: set it here, or write the value into the agent's settings`
      )
  }
  return problems > 0 ? 1 : 0
}
