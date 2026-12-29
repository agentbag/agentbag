import { isAbsolute, join } from "node:path"
import { pathToFileURL } from "node:url"
import { Worker } from "node:worker_threads"
import { HOOK_SCRIPT_NAME } from "@agentbag/contract"
import { lookAt } from "../disk.ts"
import { RUN_VARIABLE } from "../headless.ts"
import { resolveHome } from "../home.ts"
import type { Io } from "../io.ts"
import { isObject, type JsonObject } from "../json-edit.ts"
import { State } from "../state.ts"

/** An agent hands over what it says about a session at once. */
const INPUT_MS = 1_000
const SCRIPT_MS = 3_000
const DAY_MS = 24 * 60 * 60 * 1000

/** What a script of a hook gets. Its default export takes it. */
type Session = {
  agent: string
  /** The folder that the session is in. */
  cwd: string
  /** The time in milliseconds. */
  now: number
}

/** The end of a turn, as the agents name it. */
const STOP = ["Stop", "stop", "agentStop", "AfterAgent"]

/**
 * What the agents call for a hook `agentbag run-hook <script>`. It starts the
 * script, which may answer with a text. At the end of a turn the agent gets that
 * text as its next task, once in a session. Everything else is silent, and a
 * script that fails or takes too long is as if it was not there.
 */
export async function runHookCommand(
  io: Io,
  [script = "", agent = ""]: string[]
): Promise<number> {
  // The agent that improves a skill for us has sessions too.
  if (io.env[RUN_VARIABLE] || !HOOK_SCRIPT_NAME.test(script)) return 0
  try {
    const home = resolveHome(io)
    const state = new State(home.state)
    const file = join(home.state, "hooks", "scripts", script)
    if (!(await state.exists()) || !(await lookAt(file))?.isFile()) return 0

    const input: unknown = JSON.parse(await io.input(INPUT_MS))
    if (!isObject(input) || !isFirstStop(input)) return 0
    const now = io.now()
    const cwd = folderOf(input, io)
    const text = await answerOf(file, { agent, cwd, now })
    if (!text) return 0
    // Junie names no session. Once a day in a folder is the nearest to it.
    const session = sessionOf(input) ?? `${cwd} ${Math.floor(now / DAY_MS)}`
    if (await state.isFirst(`${script} ${session}`, now))
      io.out(JSON.stringify(inWordsOf(agent, text)))
  } catch {
    // A session must not suffer from a hook of the bag.
  }
  return 0
}

/** The agent ended its turn by itself, and no hook has sent it on yet. */
function isFirstStop(input: JsonObject): boolean {
  const { hook_event_name, hookEventName, status, loop_count } = input
  return (
    STOP.includes(String(hook_event_name ?? hookEventName)) &&
    input.stop_hook_active !== true &&
    !(typeof loop_count === "number" && loop_count > 0) &&
    (status === undefined || status === "completed")
  )
}

function sessionOf(input: JsonObject): string | undefined {
  const { session_id, sessionId, conversation_id } = input
  return [session_id, sessionId, conversation_id].find(
    (each) => typeof each === "string" && each !== ""
  ) as string | undefined
}

/** Cursor starts a hook in its own folder and names the project's. */
function folderOf({ cwd, workspace_roots }: JsonObject, { env }: Io): string {
  const [root] = Array.isArray(workspace_roots) ? workspace_roots : []
  const folders = [cwd, root, env.CURSOR_PROJECT_DIR]
    .filter((each) => typeof each === "string")
    // As in the address of a file: "/c:/work".
    .map((each) => each.replace(/^\/(?=[a-z]:)/i, ""))
  return folders.find((each) => isAbsolute(each)) ?? process.cwd()
}

const START = `
const { parentPort, workerData } = require("node:worker_threads")
import(workerData.address)
  .then((script) => script.default(workerData.session))
  .then((answer) => parentPort.postMessage(answer))`

/**
 * Runs a script in a thread of its own, which can be ended whatever it does.
 * What it prints is dropped, since an agent reads what a hook prints.
 */
function answerOf(file: string, session: Session): Promise<string | null> {
  return new Promise((resolve) => {
    const worker = new Worker(START, {
      eval: true,
      stdout: true,
      stderr: true,
      workerData: { address: pathToFileURL(file).href, session },
    })
    const end = (answer: unknown) => {
      clearTimeout(timer)
      void worker.terminate()
      const text = typeof answer === "string" ? answer.trim() : ""
      resolve(text || null)
    }
    const timer = setTimeout(() => end(null), SCRIPT_MS)
    worker.on("message", end)
    worker.on("error", () => end(null))
    worker.on("exit", () => end(null))
  })
}

/** How an agent is told to go on with a text. */
function inWordsOf(agent: string, text: string): JsonObject {
  return agent === "cursor"
    ? { followup_message: text }
    : { decision: "block", reason: text }
}
