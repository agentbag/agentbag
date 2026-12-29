import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  verify as verifyBytes,
} from "node:crypto"
import { once } from "node:events"
import http from "node:http"
import https, { type RequestOptions } from "node:https"
import type { AddressInfo } from "node:net"
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest"
import { botKeysResponse } from "./bot-auth"
import { publicJwk, signatureHeaders } from "./bot-signature"
import { type Asked, checkSignature } from "./bot-testing"
import { readPublic } from "./public-fetch"
import { settings } from "./settings"

const { privateKey } = generateKeyPairSync("ed25519")
/** The example of RFC 9421, appendix B.1.4, which everybody knows. */
const EXAMPLE = createPrivateKey({
  format: "jwk",
  key: {
    kty: "OKP",
    crv: "Ed25519",
    d: "n4Ni-HpISpVObnQMW0wOhCKROaIKqKtW_2ZYb2p9KcU",
    x: "JrQLj5P_89iXES9-vFgrIy29clF9CC_oPPsw3c5D0bs",
  },
})
const EXAMPLE_ID = "poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U"
const ORIGIN = settings.origin

const asked: Asked[] = []
/** The other sites. Under `/moved` is a redirect to a second one. */
const sites = http.createServer((request, response) => {
  const { host = "", ...headers } = request.headers
  asked.push({ url: `https://${host}${request.url}`, headers })
  if (request.url !== "/moved") return response.end("picture")
  response.writeHead(302, { location: "https://cdn.example.org/a.png" }).end()
})
sites.listen(0, "127.0.0.1")
await once(sites, "listening")
afterAll(() => sites.close())

beforeEach(() => {
  asked.length = 0
  settings.botSigningKey = privateKey
  const { port } = sites.address() as AddressInfo
  // Everything but the connection is real: that goes to the server above.
  vi.spyOn(https, "request").mockImplementation(((
    url: URL,
    { headers, signal }: RequestOptions,
    answer: (response: http.IncomingMessage) => void
  ) =>
    http.request(
      {
        host: "127.0.0.1",
        port,
        path: url.pathname,
        agent: false,
        signal,
        headers: { ...headers, host: url.host },
      },
      answer
    )) as typeof https.request)
})
afterEach(() => {
  vi.restoreAllMocks()
  settings.botSigningKey = null
  settings.origin = ORIGIN
})

const read = (address: string) =>
  readPublic(address, { accept: "image/png", most: 1_000, wait: 5_000 })

test("a request to another site is signed with the published key", async () => {
  expect(String(await read("https://example.com/a.png"))).toBe("picture")
  const [request] = asked
  expect(request?.headers["signature-agent"]).toBe('"https://agentbag.test"')
  const verified = await checkSignature(request as Asked)
  expect(verified.tag).toBe("web-bot-auth")
  expect(verified.signatureAgent?.uri).toBe("https://agentbag.test")
  expect(+verified.expires - +verified.created).toBe(60_000)

  // Of no use to that site for asking another one.
  const elsewhere = { ...(request as Asked), url: "https://other.example/" }
  await expect(checkSignature(elsewhere)).rejects.toThrow()
})

test("a redirected request is signed for the host it goes to", async () => {
  await read("https://example.com/moved")
  expect(asked.map(({ url }) => url)).toEqual([
    "https://example.com/moved",
    "https://cdn.example.org/a.png",
  ])
  for (const request of asked) await checkSignature(request)
  const [first, second] = asked.map(({ headers }) => headers["signature-input"])
  expect(first).not.toBe(second)
})

test("without a key nothing is signed and nothing is published", async () => {
  settings.botSigningKey = null
  await read("https://example.com/a.png")
  const names = Object.keys(asked[0]?.headers ?? {})
  expect(names.filter((name) => name.startsWith("signature"))).toEqual([])
  expect(botKeysResponse().status).toBe(404)
})

test("a request that cannot be signed is sent all the same", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  settings.origin = "http://localhost:3000"
  await read("https://example.com/a.png")
  await read("https://example.com/b.png")
  expect(asked).toHaveLength(2)
  for (const { headers } of asked) {
    expect(headers).not.toHaveProperty("signature-agent")
    expect(headers).not.toHaveProperty("signature")
  }
  expect(log).toHaveBeenCalledTimes(1)
})

test("the directory proves that it has the key, and does not show it", async () => {
  const answer = botKeysResponse()
  const { headers } = answer
  expect(headers.get("content-type")).toBe(
    "application/http-message-signatures-directory+json"
  )
  const body = await answer.text()
  const { keys } = JSON.parse(body)
  expect(keys).toHaveLength(1)
  expect(Object.keys(keys[0]).sort()).toEqual(["crv", "kid", "kty", "use", "x"])

  const input = headers.get("signature-input") ?? ""
  const parts =
    /^sig1=(\("@authority";req "content-digest"\);created=(\d+);expires=(\d+);keyid="([\w-]{43})";.*;tag="http-message-signatures-directory")$/.exec(
      input
    )
  const [, parameters, created, expires, keyid] = parts ?? []
  expect(keyid).toBe(keys[0].kid)
  // A copy that a cache may still hand out is never expired.
  const cached = /max-age=(\d+)/.exec(headers.get("cache-control") ?? "")?.[1]
  expect(Number(expires) - Number(created)).toBeGreaterThan(Number(cached))
  expect(Number(created)).toBeLessThanOrEqual(Date.now() / 1000)

  const digest = createHash("sha256").update(body).digest("base64")
  const base = [
    '"@authority";req: agentbag.test',
    `"content-digest": sha-256=:${digest}:`,
    `"@signature-params": ${parameters}`,
  ].join("\n")
  const signature = /^sig1=:(.+):$/.exec(headers.get("signature") ?? "")?.[1]
  const key = createPublicKey({ format: "jwk", key: keys[0] })
  const bytes = Buffer.from(signature ?? "", "base64")
  expect(verifyBytes(null, Buffer.from(base), key, bytes)).toBe(true)
})

test("signs as the examples of the standards do", () => {
  expect(publicJwk(EXAMPLE).kid).toBe(EXAMPLE_ID)
  // RFC 9421, appendix B.2.6.
  expect(
    signatureHeaders(
      [
        ['"date"', "Tue, 20 Apr 2021 02:07:55 GMT"],
        ['"@method"', "POST"],
        ['"@path"', "/foo"],
        ['"@authority"', "example.com"],
        ['"content-type"', "application/json"],
        ['"content-length"', "18"],
      ],
      { created: 1618884473, keyid: "test-key-ed25519" },
      EXAMPLE,
      "sig-b26"
    )
  ).toEqual({
    "signature-input":
      'sig-b26=("date" "@method" "@path" "@authority" "content-type" "content-length");created=1618884473;keyid="test-key-ed25519"',
    signature:
      "sig-b26=:wqcAqbmYJ2ji2glfAMaRy4gruYYnx2nEFN2HN6jrnDnQCK1u02Gb04v9EDgwUPiu4A0w6vuQv5lIp5WPpBKRCw==:",
  })
  // draft-ietf-webbotauth-httpsig-protocol-01, E.2.2: a request.
  const agent = '"https://signature-agent.test"'
  expect(
    signatureHeaders(
      [
        ['"@authority"', "example.com"],
        ['"signature-agent"', agent],
      ],
      {
        created: 1735689600,
        keyid: EXAMPLE_ID,
        alg: "ed25519",
        expires: 1735693200,
        nonce:
          "e8N7S2MFd/qrd6T2R3tdfAuuANngKI7LFtKYI/vowzk4lAZYadIX6wW25MwG7DCT9RUKAJ0qVkU0mEeLElW1qg==",
        tag: "web-bot-auth",
      },
      EXAMPLE,
      "sig2"
    ).signature
  ).toBe(
    "sig2=:jdq0SqOwHdyHr9+r5jw3iYZH6aNGKijYp/EstF4RQTQdi5N5YYKrD+mCT1HA1nZDsi6nJKuHxUi/5Syp3rLWBA==:"
  )
  // The same draft, E.2.3: the answer of a directory.
  expect(
    signatureHeaders(
      [
        ['"@authority";req', "signature-agent.test"],
        [
          '"content-digest"',
          "sha-256=:CADMT2aBdV/rqQr/NIru64ERQkCobVvllA4V0fLFDu0=:",
        ],
      ],
      {
        created: 1735689600,
        expires: 4889289600,
        keyid: EXAMPLE_ID,
        tag: "http-message-signatures-directory",
      },
      EXAMPLE,
      "binding"
    ).signature
  ).toBe(
    "binding=:l6P8R67tm3kujAxbHWio7ll01qrEZ0dKD/WWlGhNYEmTnFZM8Wt0VQ9zqGfvo7T/UMkBxsigzChM1Gpz7gOVBg==:"
  )
})
