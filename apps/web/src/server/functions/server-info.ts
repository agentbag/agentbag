import { DEFAULT_ORIGIN } from "@agentbag/contract"
import { createServerFn } from "@tanstack/react-start"
import { settings } from "../settings"
import { hideFaults } from "./faults"

/** What the screens need to know about the server they came from. */
export const serverInfo = createServerFn().handler(
  hideFaults(() => ({
    selfHosted: settings.selfHosted !== null,
    /** Where people and machines reach it, without a trailing slash. */
    address: settings.selfHosted ? settings.origin : DEFAULT_ORIGIN,
    /** The one address that signing in works at. */
    origin: settings.origin,
  }))
)

export type ServerInfo = Awaited<ReturnType<typeof serverInfo>>
