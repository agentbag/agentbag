import type { Place } from "./adapters/types.ts"
import { Client } from "./client.ts"
import { resolveHome } from "./home.ts"
import { type Io, UserError } from "./io.ts"
import {
  type Config,
  type Credential,
  type Lock,
  partsOffIn,
  State,
  takeLock,
} from "./state.ts"
import type { Machine } from "./sync.ts"

export type Opened = {
  place: Place
  config: Config
  credential: Credential | null
}

export async function open(io: Io): Promise<Opened> {
  const home = resolveHome(io)
  const state = new State(home.state)
  const config = await state.config()
  const place: Place = {
    io,
    home,
    state,
    ledger: await state.ledger(),
    maxFileBytes: config.maxFileBytes,
    isSetup: false,
    partsOff: partsOffIn(config),
  }
  return { place, config, credential: await state.credential() }
}

/** The client of a signed-in machine. The token goes only to its own server. */
export function signedIn(io: Io, { credential }: Opened): Client {
  if (!credential)
    throw new UserError("This machine is not signed in. Run: agentbag login")
  return new Client(io, credential.origin, credential.token)
}

const notSetUp = () =>
  new UserError("This machine is not set up. Run: agentbag setup")

/** What to do while another run has the lock. */
type Busy = "wait" | "join" | "skip"

/**
 * Runs with the machine's lock. `null` when another run did the work instead:
 * `join` waits for its end, `skip` does not.
 */
export async function withMachine<T>(
  io: Io,
  run: (machine: Machine) => Promise<T>,
  busy: Busy = "wait"
): Promise<T | null> {
  const opened = await open(io)
  if (!opened.config.consent) throw notSetUp()
  signedIn(io, opened)
  return withLock(
    io,
    async (lock) => {
      // Read again: another run may have ended just now.
      const { place, config, credential } = await open(io)
      if (!config.consent) {
        await lock.release()
        await place.state.removeIfGone()
        throw notSetUp()
      }
      const client = signedIn(io, { place, config, credential })
      try {
        return await run({ place, config, client, lock })
      } finally {
        if (await place.state.exists()) await place.state.saveConfig(config)
      }
    },
    busy
  )
}

const LOCK_WAIT_MS = 60_000

export async function withLock<T>(
  io: Io,
  run: (lock: Lock) => Promise<T>,
  busy: Busy = "wait"
): Promise<T | null> {
  const { state } = resolveHome(io)
  const start = io.now()
  let lock = await takeLock(state)
  const wasBusy = lock === null
  while (!lock) {
    if (busy === "skip") return null
    if (io.now() - start > LOCK_WAIT_MS)
      throw new UserError("Another agentbag is still running. Try again later.")
    await io.sleep(200)
    lock = await takeLock(state)
  }
  try {
    return wasBusy && busy === "join" ? null : await run(lock)
  } finally {
    await lock.release()
  }
}
