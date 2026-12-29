import {
  CLI_NAME,
  SKILL_UPDATE_AGENTS,
  type SkillUpdateAgent,
} from "@agentbag/contract"
import { ApiFailure } from "../client.ts"
import { readyAgent } from "../headless.ts"
import { AGENT_NAMES } from "../home.ts"
import { clean, type Io, UserError } from "../io.ts"
import { withMachine } from "../open.ts"
import { rememberSetting, startsToday, undoUpdates } from "../skill-updates.ts"
import { activeConsent, type Config, type State } from "../state.ts"

export async function skillUpdatesCommand(
  io: Io,
  [action = "status"]: string[]
): Promise<number> {
  if (action === "undo") return undo(io)
  if (!["on", "off", "status"].includes(action))
    throw new UserError(
      `Use: ${CLI_NAME} skill-updates on | off | status | undo`
    )
  await withMachine(io, async ({ place, config, client, lock }) => {
    const { state } = place
    if (action !== "status")
      try {
        await client.updateSkillUpdates({ enabled: action === "on" })
      } catch (error) {
        if (error instanceof ApiFailure && error.status === 404)
          throw new UserError("This server has no skill updates.")
        throw error
      }
    await rememberSetting(state, await client.me(), lock)
    if (action === "on") {
      io.out(
        "When a session has ended, your own agent improves the skills it used."
      )
      io.out(
        "It reads the skill and an excerpt of the session, without the secrets that were found in it. That goes:"
      )
      for (const agent of SKILL_UPDATE_AGENTS)
        io.out(`  with ${AGENT_NAMES[agent]} ${RECEIVERS[agent]}`)
      io.out(`Each update is a version. Undo: ${CLI_NAME} skill-updates undo`)
    }
    for (const line of await describe(io, state, config)) io.out(line)
  })
  return 0
}

/** Who gets the excerpt of a session. */
const RECEIVERS: Record<SkillUpdateAgent, string> = {
  claude: "to Anthropic, on your API key",
  codex: "to OpenAI, on your Codex login",
  copilot: "to GitHub, on your Copilot login",
}

async function undo(io: Io): Promise<number> {
  await withMachine(io, async (machine) => {
    const result = await undoUpdates(machine)
    if (!result) throw new UserError("There is no update to take back.")
    const { undone, left } = result
    if (undone.length > 0)
      io.out(`Took back the update of ${undone.map(clean).join(", ")}.`)
    for (const name of left)
      io.out(
        `Left as it is: ${clean(name)}, which was changed after its update. See History on the website.`
      )
  })
  return 0
}

/** What `status` says. Reads only this machine. */
export async function describe(
  io: Io,
  state: State,
  config: Config
): Promise<string[]> {
  const known = await state.skillUpdates()
  const { setting, isOnPlan, last } = known
  if (!setting?.enabled) return ["Skill updates: off."]
  if (!isOnPlan)
    return ["Skill updates: do not run, since they are part of Pro."]
  const count = startsToday(known, io.now())
  const lines = [
    `Skill updates: on, ${count} of ${setting.dailyCap} agent starts today.`,
  ]
  const consent = activeConsent(config)
  for (const agent of SKILL_UPDATE_AGENTS) {
    if (!consent?.agents[agent]) continue
    const ready = setting.agents.includes(agent)
      ? await readyAgent(io, agent)
      : { why: "is turned off for them." }
    const text = "why" in ready ? ready.why : "may run."
    lines.push(`  ${AGENT_NAMES[agent]}: ${text}`)
  }
  if (last)
    lines.push(
      `  Last: ${last.at.slice(0, 16).replace("T", " ")} UTC. ${clean(last.message)}`
    )
  return lines
}

/** Tells once about the updates since the user last ran a command. */
export async function printNotice(io: Io, state: State): Promise<void> {
  const notice = await state.notice()
  if (!notice || notice.isTold) return
  // It stays for `skill-updates undo`.
  await state.saveNotice({ ...notice, isTold: true })
  const names = new Set(notice.updates.map(({ skill }) => clean(skill)))
  io.out(
    `Updated ${[...names].join(", ")} after your last session. Undo: ${CLI_NAME} skill-updates undo`
  )
}
