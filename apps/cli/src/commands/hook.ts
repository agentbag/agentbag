import { RUN_VARIABLE } from "../headless.ts"
import { resolveHome } from "../home.ts"
import { type Io, UserError } from "../io.ts"
import { withMachine } from "../open.ts"
import { isWorkWaiting, updateSkills } from "../skill-updates.ts"
import { State } from "../state.ts"
import { sessionFrom } from "../transcript.ts"
import { runStep } from "./sync.ts"

const BUDGET_MS = 2_000
/** An agent hands over what it says about a session at once. */
const INPUT_MS = 1_000

/**
 * What the agents' session hooks call. It prints nothing, since an agent reads
 * what a hook prints, and never fails: a session must not suffer from a sync.
 */
export async function hookCommand(io: Io, name: string | undefined) {
  const home = resolveHome(io)
  const { state } = home
  // The agent that improves a skill for us has sessions too.
  if (io.env[RUN_VARIABLE]) return 0
  try {
    if (name === "session-start") {
      // On its own from the start, so that nothing has to be handed over. It
      // does not run in the repository that the session is in.
      if (await new State(state).exists())
        await io.detach(["hook", "background-sync"], state, BUDGET_MS)
    } else if (name === "background-sync") {
      const isWaiting = await withMachine(
        io,
        async (machine) => {
          await runStep(machine, "sync")
          return isWorkWaiting(machine)
        },
        "skip"
      )
      // On its own again: the start of the session waits for this process. Not
      // in our folder, which Windows would keep after an uninstall.
      if (isWaiting) await io.detach(["hook", "skill-updates"], home.root, 0)
    } else if (name === "background-push") {
      // It waits for a run that is on its way: that one may have looked before
      // the last edit. When there is nothing left to send, it sends nothing.
      await withMachine(io, (machine) => runStep(machine, "push"))
    } else if (name === "session-push") {
      // The end of a session of an agent that does not improve skills. What it
      // says about the session is not read.
      const files = new State(state)
      if ((await files.exists()) && (await files.credential()))
        await io.detach(["hook", "background-push"], home.root, 0)
    } else if (name === "skill-updates") {
      await updateSkills(io)
    } else if (name === "session-end") {
      const files = new State(state)
      if (!(await files.exists()) || !(await files.credential())) return 0
      // What the session changed goes to the bag. First of all, since an agent
      // gives this hook little time, and on its own, since a push takes longer.
      await io.detach(["hook", "background-push"], home.root, 0)
      // Only noted down. The next start of a session looks at it.
      const at = new Date(io.now()).toISOString()
      const session = sessionFrom(await io.input(INPUT_MS), home, at)
      if (session) await files.saveSession(session)
      await files.sessions(io.now())
    } else throw new UserError("Unknown hook")
  } catch {
    // `status` shows what went wrong in the last sync.
  }
  return 0
}
