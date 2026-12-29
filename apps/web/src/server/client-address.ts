import { isIP } from "node:net"
import { getIP } from "better-auth/api"
import { settings } from "./settings"

/**
 * agentbag.dev only accepts connections from Cloudflare, so nobody else can set
 * its header. In front of a self-hosted server stands a proxy of its owner,
 * which has to put the one address it saw into the other.
 */
export const CLIENT_ADDRESS_HEADER = settings.selfHosted
  ? "x-forwarded-for"
  : "cf-connecting-ip"

/** The visitor's address. A header with more than one is not believed. */
export function clientAddress(headers: Headers) {
  const address = headers.get(CLIENT_ADDRESS_HEADER) ?? ""
  return isIP(address) ? address : null
}

/**
 * Whom a limit counts. One customer holds a whole /64 of IPv6 addresses, so
 * those count as one, as Better Auth does it. Visitors without an address all
 * count as one.
 */
export function clientNetwork(headers: Headers) {
  const ipAddress = { ipAddressHeaders: [CLIENT_ADDRESS_HEADER] }
  return getIP(headers, { advanced: { ipAddress } }) ?? "unknown"
}
