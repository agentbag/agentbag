import { type Agent, CLI_NAME } from "@agentbag/contract"
import { ApiFailure, Client } from "../client.ts"
import { detectAgents } from "../home.ts"
import { clean, type Io, UserError } from "../io.ts"
import { type Opened, open, signedIn, withLock } from "../open.ts"
import { type Credential, forgetVersion, LEFT_SERVER } from "../state.ts"

/** Only a server on this machine may do without encryption. */
export function checkOrigin(text: string): string {
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new UserError(`"${clean(text)}" is not a web address.`)
  }
  const isLocal = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLocal))
    throw new UserError("The server's address must start with https://")
  return url.origin
}

/** Characters that the server refuses in a name, since they are not visible. */
function machineName(name: string): string {
  const visible = name.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, "").trim()
  return visible.slice(0, 64).trim() || "machine"
}

/**
 * What was agreed to and what was not sent yet belong to the server that this
 * machine leaves. The files stay, and another setup shows them first.
 */
async function leaveServer({ place, config }: Opened): Promise<void> {
  const { state, ledger } = place
  await state.removePending()
  await state.removeSkillUpdates()
  await state.removeWentBack()
  if (ledger.bagId !== null) ledger.bagId = LEFT_SERVER
  forgetVersion(ledger)
  Object.assign(ledger, { pushed: {}, claimed: {} })
  await state.saveLedger(ledger)
  Object.assign(config, { consent: null, bag: null, isMemoryAsked: false })
  Object.assign(config, { followed: null, keepsChoice: false })
}

/**
 * Shows a code, and waits until it is confirmed in the browser. The server is
 * remembered only after that.
 */
export async function signIn(
  io: Io,
  opened: Opened,
  server = opened.config.origin
): Promise<Credential> {
  const { place, config } = opened
  const { state, home } = place
  // The installation id has to stay the same on the next attempt.
  await state.saveConfig(config)
  const client = new Client(io, server)
  const agents: Agent[] = await detectAgents(home)
  const device = await client.startDevice({
    installationId: config.installationId,
    machine: {
      name: machineName(io.machine.name),
      os: io.machine.os.slice(0, 100),
      agents,
      cliVersion: io.version,
    },
  })
  io.out(`Open ${clean(device.verificationUri)}`)
  io.out(`and enter the code ${clean(device.userCode)}`)

  let interval = device.interval
  const end = io.now() + device.expiresIn * 1000
  while (io.now() < end) {
    await io.sleep(interval * 1000)
    try {
      const { token, machineId, bagId, account } = await client.pollDevice({
        deviceCode: device.deviceCode,
      })
      const { origin } = client
      const { email } = account
      const credential = { origin, token, machineId, bagId, email }
      const before = opened.credential?.origin ?? config.origin
      // Before the new credential: with it, nothing of the old one may be sent.
      if (before !== origin) await leaveServer(opened)
      // A tool from before this was noted down followed this one.
      else config.followed ??= opened.credential?.machineId ?? null
      config.origin = origin
      await state.saveConfig(config)
      await state.saveCredential(credential)
      io.out(`Signed in as ${clean(email)}.`)
      return credential
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error
      if (error.code === "slow_down")
        interval = intervalIn(error.details) ?? interval + 5
      else if (error.code === "access_denied")
        throw new UserError("The request was denied in the browser.")
      else if (error.code === "expired_token") break
      else if (error.code !== "authorization_pending") throw error
    }
  }
  throw new UserError(`The code has expired. Run ${CLI_NAME} login again.`)
}

function intervalIn(details: unknown): number | undefined {
  if (typeof details !== "object" || details === null) return undefined
  const { interval } = details as { interval?: unknown }
  return typeof interval === "number" && interval > 0 ? interval : undefined
}

export async function loginCommand(
  io: Io,
  server: string | undefined
): Promise<number> {
  await withLock(io, async () => {
    const opened = await open(io)
    const origin = server && checkOrigin(server)
    const { bagId } = await signIn(io, opened, origin || undefined)
    const { config } = opened
    if (config.bag && config.bag.id !== bagId) {
      const { bags } = await signedIn(io, await open(io)).listBags()
      // Another account: what this machine knows is of a bag it cannot reach.
      if (!bags.some(({ id }) => id === config.bag?.id)) {
        Object.assign(config, { consent: null, followed: null })
        config.keepsChoice = false
        await opened.place.state.saveConfig(config)
      }
    }
    io.out(
      config.consent
        ? `Run ${CLI_NAME} sync to sync now.`
        : `Run ${CLI_NAME} setup to choose what to sync.`
    )
  })
  return 0
}

export async function logoutCommand(io: Io): Promise<number> {
  await withLock(io, async () => {
    const opened = await open(io)
    if (!opened.credential) {
      io.out("This machine is not signed in.")
      return
    }
    await endCredential(io, opened)
    io.out("Signed out. Your files stay as they are.")
  })
  return 0
}

/** Ends it on the server too, when that can be reached. */
export async function endCredential(io: Io, opened: Opened): Promise<void> {
  try {
    await signedIn(io, opened).logout()
  } catch (error) {
    if (!(error instanceof ApiFailure && error.code === "unauthorized"))
      io.err(
        "The server could not be told. Remove this machine on the website too."
      )
  }
  await opened.place.state.removeCredential()
}
