import { lookup } from "node:dns"
import type { IncomingMessage } from "node:http"
import https from "node:https"
import { BlockList, isIP, type LookupFunction } from "node:net"
import { CLI_NAME } from "@agentbag/contract"
import { signedHeaders } from "./bot-auth"

/*
 * Reads a file from an address that a stranger wrote. It must never reach what
 * only this server can reach, so the address is looked at three times: as it is
 * written, after each redirect, and as the numbers that its name stands for.
 */

const MOST_REDIRECTS = 3

/**
 * There is nothing for us at the address, and an hour later there will not be
 * either. Any other error may pass: the maker's server is busy, or the network.
 */
export class NothingThere extends Error {}

/** Answers of a server that is there and cannot say more right now. */
const isForNow = (status: number) =>
  status === 408 || status === 425 || status === 429 || status >= 500

const RESERVED = new BlockList()
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const) {
  RESERVED.addSubnet(network, prefix, "ipv4")
}
// Inside the block of public addresses: tunnels to IPv4, and documentation.
for (const [network, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const) {
  RESERVED.addSubnet(network, prefix, "ipv6")
}
const PUBLIC_IPV6 = new BlockList()
PUBLIC_IPV6.addSubnet("2000::", 3, "ipv6")

/** Whether an IP address belongs to the public internet. */
export function isPublicIp(address: string) {
  const family = isIP(address)
  if (family === 4) return !RESERVED.check(address, "ipv4")
  return (
    family === 6 &&
    PUBLIC_IPV6.check(address, "ipv6") &&
    !RESERVED.check(address, "ipv6")
  )
}

/** An https address with a name for a host and nothing unusual, or `null`. */
export function publicAddress(text: string, base?: URL) {
  if (!URL.canParse(text, base)) return null
  const url = new URL(text, base)
  const host = url.hostname.replace(/^\[|\]$/g, "")
  const isPlain =
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === ""
  return isPlain && isIP(host) === 0 ? url : null
}

/**
 * The lookup of the connection itself, so that the address which was checked is
 * the one that is connected to. One that is not public refuses them all.
 */
export const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, found) => {
    if (error) return callback(error, "", 0)
    const [first] = found
    if (!first || !found.every(({ address }) => isPublicIp(address))) {
      return callback(new NothingThere("Not a public address"), "", 0)
    }
    if (options.all) return callback(null, found)
    callback(null, first.address, first.family)
  })
}

function ask(url: URL, accept: string, signal: AbortSignal) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    const request = https.request(
      url,
      {
        // A connection of its own: none that was made without the check.
        agent: false,
        lookup: publicLookup,
        signal,
        headers: {
          accept,
          "accept-encoding": "identity",
          "user-agent": CLI_NAME,
          // Of this host alone: a redirect comes back here for its own.
          ...signedHeaders(url),
        },
      },
      resolve
    )
    request.on("error", reject)
    request.end()
  })
}

/** The bytes at a public address. It throws when there are none, or too many. */
export async function readPublic(
  address: string,
  { accept, most, wait }: { accept: string; most: number; wait: number }
) {
  const signal = AbortSignal.timeout(wait)
  let url = publicAddress(address)
  for (let redirects = 0; url; redirects++) {
    const answer = await ask(url, accept, signal)
    const { statusCode = 0, headers } = answer
    if (statusCode >= 300 && statusCode < 400 && headers.location) {
      answer.destroy()
      if (redirects === MOST_REDIRECTS)
        throw new NothingThere("Too many redirects")
      url = publicAddress(headers.location, url)
      continue
    }
    if (statusCode !== 200 || Number(headers["content-length"] ?? 0) > most) {
      answer.destroy()
      const reason = `Nothing to read, status ${statusCode}`
      throw isForNow(statusCode) ? new Error(reason) : new NothingThere(reason)
    }
    const chunks: Buffer[] = []
    let size = 0
    // Leaving the loop closes the connection.
    for await (const chunk of answer as AsyncIterable<Buffer>) {
      size += chunk.length
      if (size > most) throw new NothingThere("Too large")
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  }
  throw new NothingThere("Not an address that is read")
}
