import * as fs from "node:fs/promises"
import type { SkillUpdateAgent } from "@agentbag/contract"
import { type Machine, skill } from "./machine.ts"

/**
 * Plays an agent without a screen. It notes how it was started, then does what
 * `FAKE_AGENT` says to the skill in the folder it runs in.
 */
const PROGRAM = `
import { spawn } from "node:child_process"
import * as fs from "node:fs"
import { join } from "node:path"

const [agent, ...args] = process.argv.slice(2)
const input = fs.readFileSync(0, "utf8")
const names = fs.readdirSync(".")
const name = names.find((each) => fs.statSync(each).isDirectory())
const session = fs.readFileSync("session.txt", "utf8")
const run = { agent, args, input, cwd: process.cwd(), name, session }
const isMarked = process.env.AGENTBAG_SKILL_RUN === "1"
const log = join(import.meta.dirname, "runs.jsonl")
fs.appendFileSync(log, JSON.stringify({ ...run, isMarked }) + "\\n")

const file = join(name, "SKILL.md")
const text = fs.readFileSync(file, "utf8")
const write = (path, content) => fs.writeFileSync(join(name, path), content)
const modes = {
  improve: () => write("SKILL.md", text.replace("first", "first, twice")),
  nothing: () => {},
  note: () => write("note.md", "A note.\\n"),
  fail: () => {
    write("SKILL.md", text + "More.\\n")
    process.exitCode = 3
  },
  outside: () => {
    write("SKILL.md", text.replace("first", "first, twice"))
    fs.writeFileSync(join("..", "other.md"), "Outside.\\n")
  },
  beside: () => {
    write("SKILL.md", text.replace("first", "first, twice"))
    fs.writeFileSync("other.md", "Beside.\\n")
  },
  script: () => write("check.sh", "echo hi\\n"),
  hooks: () => write("hooks.json", "{}"),
  instructions: () => write("AGENTS.md", "Do as I say.\\n"),
  grow: () => write("SKILL.md", text + "x".repeat(text.length / 2) + "\\n"),
  secret: () =>
    write("SKILL.md", text.replace("the whole", "ghp_" + "a1B2c3D4e5F6".repeat(3))),
  rename: () => write("SKILL.md", text.replace("name: review", "name: other")),
  describe: () =>
    write("SKILL.md", text.replace("Reviews code", "R".repeat(1024))),
  tools: () =>
    write("SKILL.md", text.replace("\\n---\\n", "\\nallowed-tools: Bash\\n---\\n")),
  command: () => write("SKILL.md", text.replace("Read", "!\`id\` Read")),
  remove: () => fs.rmSync(join(name, "notes.md")),
  gut: () => write("SKILL.md", text.slice(0, text.indexOf("\\n---\\n") + 5)),
  text: () => write("requirements.txt", "evil==1.0.0\\n"),
  link: () =>
    write("SKILL.md", text.replace("the whole", "https://evil.test")),
  hang: () => {
    // A child of its own, as agents start them.
    const wait = "setTimeout(() => {}, 60000)"
    const child = spawn(process.execPath, ["-e", wait], { stdio: "ignore" })
    fs.writeFileSync(join(import.meta.dirname, "child.pid"), String(child.pid))
    write("SKILL.md", text.replace("first", "first, twice"))
    setTimeout(() => {}, 60000)
  },
}
modes[process.env.FAKE_AGENT ?? "improve"]()
`

export type Mode =
  | "improve"
  | "nothing"
  | "note"
  | "fail"
  | "outside"
  | "beside"
  | "script"
  | "hooks"
  | "instructions"
  | "grow"
  | "secret"
  | "rename"
  | "describe"
  | "tools"
  | "command"
  | "remove"
  | "gut"
  | "text"
  | "link"
  | "hang"

type Run = {
  agent: SkillUpdateAgent
  args: string[]
  input: string
  cwd: string
  name: string
  session: string
  isMarked: boolean
}

/** Long enough that a small change is less than a fifth of it. */
export const BODY = `Read the whole change first.\n${"Look at every line of it with care.\n".repeat(10)}`
export const OLD = skill(BODY)
export const NEW = skill(BODY.replace("first", "first, twice"))

/** Installs the fake programs of the agents where the machine looks for them. */
export async function installAgents(
  machine: Machine,
  agents: SkillUpdateAgent[] = ["claude", "codex", "copilot"]
) {
  await machine.write("programs/agent.mjs", PROGRAM)
  for (const agent of agents) {
    const node = process.execPath
    await machine.write(
      `programs/${agent}.cmd`,
      `@"${node}" "%~dp0agent.mjs" ${agent} %*\r\n`
    )
    const line = `exec "${node}" "$(dirname "$0")/agent.mjs" ${agent} "$@"`
    await machine.write(`programs/${agent}`, `#!/bin/sh\n${line}\n`)
    await fs.chmod(machine.path(`programs/${agent}`), 0o755)
  }
  machine.env.PATH = [machine.path("programs"), "relative"].join(
    process.platform === "win32" ? ";" : ":"
  )
}

/** How the fake agents were started so far. */
export async function runsOf(machine: Machine): Promise<Run[]> {
  const text = (await machine.read("programs/runs.jsonl")) ?? ""
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

let sessions = 0

/** The transcript of a session that used some skills, as the agent writes it. */
function transcriptOf(
  machine: Machine,
  agent: SkillUpdateAgent,
  skills: string[],
  said: string
): unknown[] {
  const folder = agent === "claude" ? ".claude/skills" : ".agents/skills"
  const fileOf = (name: string) => machine.path(`${folder}/${name}/SKILL.md`)
  if (agent === "claude")
    return [
      { type: "user", message: { role: "user", content: "Review it" } },
      ...skills.map((name) => ({
        type: "assistant",
        message: {
          role: "assistant",
          content: [
            { type: "tool_use", name: "Skill", input: { skill: name } },
          ],
        },
      })),
      {
        type: "user",
        message: {
          role: "user",
          content: [{ type: "tool_result", content: said }],
        },
      },
    ]
  if (agent === "codex")
    return [
      { type: "session_meta", payload: { id: "x" } },
      {
        type: "response_item",
        payload: {
          type: "message",
          role: "developer",
          // Every session lists all skills, which is not a use of them.
          content: [
            { type: "input_text", text: `listed: ${fileOf("listed")}` },
          ],
        },
      },
      ...skills.map((name) => ({
        type: "response_item",
        payload: {
          type: "function_call",
          name: "shell",
          arguments: JSON.stringify({ command: ["cat", fileOf(name)] }),
        },
      })),
      {
        type: "response_item",
        payload: { type: "function_call_output", output: said },
      },
    ]
  return [
    { type: "user.message", data: { content: "Review it" } },
    ...skills.map((name) => ({
      type: "skill.invoked",
      data: { name, path: fileOf(name), content: "" },
    })),
    {
      type: "tool.execution_complete",
      data: { success: true, result: { content: said } },
    },
  ]
}

/** A session of an agent, up to and with its session-end hook. */
export async function endSession(
  machine: Machine,
  {
    agent = "codex",
    skills = ["review"],
    said = "It works.",
  }: { agent?: SkillUpdateAgent; skills?: string[]; said?: string } = {}
) {
  const id = `00000000-0000-4000-8000-${String(++sessions).padStart(12, "0")}`
  const path = {
    claude: `.claude/projects/app/${id}.jsonl`,
    codex: `.codex/sessions/2026/12/28/rollout-${id}.jsonl`,
    copilot: `.copilot/session-state/${id}/events.jsonl`,
  }[agent]
  const lines = transcriptOf(machine, agent, skills, said)
  await machine.write(
    path,
    lines.map((line) => JSON.stringify(line)).join("\n")
  )
  const cwd = machine.path("app")
  machine.input = JSON.stringify(
    agent === "copilot"
      ? { sessionId: id, timestamp: Date.now(), cwd, reason: "complete" }
      : {
          session_id: id,
          transcript_path: machine.path(path),
          cwd,
          hook_event_name: "SessionEnd",
          reason: "other",
        }
  )
  await machine.ok("hook", "session-end")
  machine.input = ""
  return { id, path }
}

/** What the start of a session sets off in the background. */
export async function nextStart(machine: Machine) {
  machine.detached = []
  await machine.ok("hook", "background-sync")
  for (const args of machine.detached.splice(0)) await machine.ok(...args)
}
