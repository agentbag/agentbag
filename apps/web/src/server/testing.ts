/** What the server's tests share. Mail and Turnstile are the only fakes. */
import {
  createHash,
  createHmac,
  generateKeyPairSync,
  randomBytes,
  randomInt,
  randomUUID,
  sign,
} from "node:crypto"
import {
  type Change,
  FetchBlobsResponse,
  type FileEntry,
  ListVersionsResponse,
  type PaidPlan,
  PushVersionResponse,
  ResolvedBagResponse,
  RestoreVersionResponse,
} from "@agentbag/contract"
import { eq } from "drizzle-orm"
import { expect, vi } from "vitest"
import { api } from "./api/v1"
import { handleAuthRequest } from "./auth/handler"
import { CLIENT_ADDRESS_HEADER } from "./client-address"
import { db } from "./db"
import { apiRateLimit, membership, user } from "./db/schema"
import { type Mail, mailer } from "./mail"
import { hashCredential } from "./services/credentials"
import * as deviceGrants from "./services/deviceGrants"
import { settings } from "./settings"

const outbox: Mail[] = []
mailer.deliver = async (mail) => {
  outbox.push(mail)
}

/** The link in the newest mail to an address. It is sent after the answer. */
export async function mailedLink(address: string, subject: RegExp) {
  const mail = await vi.waitFor(() => {
    const found = mailsTo(address)
      .filter((mail) => subject.test(mail.subject))
      .at(-1)
    if (!found) throw new Error(`No mail to ${address}`)
    return found
  })
  return new URL(/https:\S+/.exec(mail.text)?.[0] ?? "")
}

/** The token in the link of the newest mail to an address. */
export async function mailedToken(address: string, subject: RegExp) {
  return (await mailedLink(address, subject)).searchParams.get("token") ?? ""
}

/** Waits for the work that goes on after an answer, such as sending mail. */
export function settled() {
  return new Promise((resolve) => setTimeout(resolve, 300))
}

export function mailsTo(address: string) {
  return outbox.filter((mail) => mail.to === address)
}

export function newAddress() {
  return Array.from({ length: 4 }, () => randomInt(1, 255)).join(".")
}

export const PASSWORD = "correct horse battery"

/** One browser: it keeps its cookies and has its own network address. */
export class Browser {
  readonly address = newAddress()
  readonly #cookies = new Map<string, string>()
  readonly #handler: (request: Request) => Promise<Response>

  constructor(handler = handleAuthRequest) {
    this.#handler = handler
  }

  get headers() {
    return new Headers({
      cookie: [...this.#cookies].map((pair) => pair.join("=")).join("; "),
      origin: settings.origin,
      [CLIENT_ADDRESS_HEADER]: this.address,
    })
  }

  async request(path: string, body?: object, extra: object = {}) {
    const headers = this.headers
    for (const [name, value] of Object.entries(extra)) headers.set(name, value)
    if (body) headers.set("content-type", "application/json")
    const response = await this.#handler(
      new Request(new URL(`/api/auth${path}`, settings.origin), {
        method: body ? "POST" : "GET",
        body: body && JSON.stringify(body),
        headers,
      })
    )
    for (const cookie of response.headers.getSetCookie()) {
      const [, name = "", value = ""] = /^([^=]+)=([^;]*)/.exec(cookie) ?? []
      if (value && !/max-age=0/i.test(cookie)) this.#cookies.set(name, value)
      else this.#cookies.delete(name)
    }
    return response
  }

  signUp(email: string, extra?: object) {
    return this.request("/sign-up/email", { email }, extra)
  }

  signIn(email: string, password = PASSWORD) {
    return this.request("/sign-in/email", { email, password })
  }

  async session(): Promise<{ user: { id: string; email: string } } | null> {
    return (await this.request("/get-session")).json()
  }
}

/** An account that set its password, signed in in a browser. */
export async function newAccount() {
  const email = `${randomUUID()}@example.com`
  const browser = new Browser()
  expect((await browser.signUp(email)).status).toBe(200)
  const token = await mailedToken(email, /^Set your/)
  const set = { newPassword: PASSWORD, token }
  expect((await browser.request("/reset-password", set)).status).toBe(200)
  expect((await browser.signIn(email)).status).toBe(200)
  const [row] = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.email, email))
  if (!row) throw new Error("The account was not stored")
  return { id: row.id, email, browser }
}

/** Puts a machine on an account and gives it its credential. */
export async function addMachine(
  accountId: string,
  { installationId = randomUUID(), name = "laptop" } = {}
) {
  const about = { installationId, name, os: "linux", agents: [] }
  const { userCode, deviceCode } = await deviceGrants.start(
    { ...about, cliVersion: "1.0.0" },
    newAddress()
  )
  expect(await deviceGrants.approve(accountId, userCode)).toBe(true)
  return deviceGrants.poll(deviceCode)
}

export async function goPro(
  accountId: string,
  status = "active",
  plan: PaidPlan = "pro"
) {
  await db.insert(membership).values({
    accountId,
    whopMembershipId: `mem_${randomUUID()}`,
    whopProductId: "prod_test",
    whopVariantId: "plan_test",
    plan,
    status,
  })
}

export async function endPro(accountId: string) {
  await db
    .update(membership)
    .set({ status: "expired" })
    .where(eq(membership.accountId, accountId))
}

/** As if this many events of a key had been counted already. */
export async function countTo(key: string, count: number) {
  await db
    .update(apiRateLimit)
    .set({ count })
    .where(eq(apiRateLimit.key, hashCredential(key)))
}

type Call = {
  token?: string
  /** Bytes are sent as they are, anything else as JSON. */
  body?: unknown
  headers?: Record<string, string>
  /** Each call has its own unless it names one. `null` sends none. */
  address?: string | null
}

/** A request to `/api/v1`, as the command line tool sends it. */
export async function call(
  method: string,
  path: string,
  { token, body, headers: extra, address = newAddress() }: Call = {}
) {
  const headers = new Headers({
    "x-client-version": "cli/1.0.0 (linux)",
    ...extra,
  })
  if (address) headers.set(CLIENT_ADDRESS_HEADER, address)
  if (token) headers.set("authorization", `Bearer ${token}`)
  const isRaw = body instanceof Uint8Array
  if (body !== undefined) {
    const type = isRaw ? "octet-stream" : "json"
    headers.set("content-type", `application/${type}`)
  }
  return api.fetch(
    new Request(new URL(`/api/v1${path}`, settings.origin), {
      method,
      headers,
      body: isRaw ? new Uint8Array(body) : JSON.stringify(body),
    })
  )
}

export function sha256(content: string | Uint8Array) {
  return createHash("sha256").update(content).digest("hex")
}

/** The entry of a text file, as the tool works it out. */
export function entryOf(text: string): FileEntry {
  return { sha256: sha256(text), size: Buffer.byteLength(text) }
}

/** A signed-in command line tool that works on one bag. */
export class Tool {
  readonly token: string
  readonly machineId: string
  readonly bagId: string

  constructor(machine: { token: string; machineId: string; bagId: string }) {
    this.token = machine.token
    this.machineId = machine.machineId
    this.bagId = machine.bagId
  }

  /** The same machine on another bag. */
  on(bagId: string) {
    return new Tool({ ...this, bagId })
  }

  call(
    method: string,
    path: string,
    body?: unknown,
    headers?: Call["headers"]
  ) {
    const { token, bagId } = this
    return call(method, `/bags/${bagId}${path}`, { token, body, headers })
  }

  upload(content: string | Uint8Array, address = sha256(content)) {
    return this.call("PUT", `/blobs/${address}`, Buffer.from(content))
  }

  /** `text` puts a file, `null` deletes it. */
  changes(files: Record<string, string | null>): Change[] {
    return Object.entries(files).map(([path, text]) =>
      text === null
        ? { path, op: "delete" }
        : { path, op: "put", ...entryOf(text) }
    )
  }

  send(changes: Change[], baseSeq: number, changeId: string = randomUUID()) {
    return this.call("POST", "/versions", { changeId, baseSeq, changes })
  }

  /** Uploads what is new and pushes it, as the tool does. */
  async push(
    files: Record<string, string | null>,
    baseSeq: number,
    changeId?: string
  ) {
    for (const text of Object.values(files)) {
      if (text !== null) expect((await this.upload(text)).status).toBe(204)
    }
    const response = await this.send(this.changes(files), baseSeq, changeId)
    expect(response.status).toBe(200)
    return PushVersionResponse.parse(await response.json())
  }

  async resolved() {
    const response = await this.call("GET", "/resolved")
    expect(response.status).toBe(200)
    return ResolvedBagResponse.parse(await response.json())
  }

  /** The text of every file of the bag, by path. */
  async pull() {
    const { files } = await this.resolved()
    const entries = Object.entries(files) as [string, FileEntry][]
    const hashes = entries.map(([, file]) => file.sha256)
    const { blobs } = await this.fetch(hashes)
    const texts = new Map(
      blobs.map(({ sha256, data }) => [
        sha256,
        Buffer.from(data, "base64").toString(),
      ])
    )
    return Object.fromEntries(
      entries.map(([path, file]) => [path, texts.get(file.sha256)])
    )
  }

  async fetch(hashes: string[]) {
    const response = await this.call("POST", "/blobs/fetch", { sha256: hashes })
    expect(response.status).toBe(200)
    return FetchBlobsResponse.parse(await response.json())
  }

  async versions(query = "") {
    const response = await this.call("GET", `/versions${query}`)
    expect(response.status).toBe(200)
    return ListVersionsResponse.parse(await response.json()).versions
  }

  tryRestore(seq: number, body: object = {}) {
    const path = `/versions/${seq}/restore`
    return this.call("POST", path, { changeId: randomUUID(), ...body })
  }

  async restore(seq: number, body?: object) {
    const response = await this.tryRestore(seq, body)
    expect(response.status).toBe(200)
    return RestoreVersionResponse.parse(await response.json())
  }
}

/** A new account with a machine on its personal bag. */
export async function newTool() {
  const account = await newAccount()
  return { account, tool: new Tool(await addMachine(account.id)) }
}

/** The code an authenticator app shows for the address in its QR code. */
export function authenticatorCode(totpUri: string) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
  const secret = new URL(totpUri).searchParams.get("secret") ?? ""
  const bits = [...secret.replace(/=+$/, "")]
    .map((char) => alphabet.indexOf(char).toString(2).padStart(5, "0"))
    .join("")
  const key = Buffer.from(
    (bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2))
  )
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)))
  const hash = createHmac("sha1", key).update(counter).digest()
  const offset = (hash.at(-1) ?? 0) & 15
  const number = hash.readUInt32BE(offset) & 0x7fffffff
  return String(number % 1_000_000).padStart(6, "0")
}

/**
 * A security key with one passkey: what it answers when a browser asks for a
 * new one, and what it answers at a sign-in with it.
 */
export function newPasskey(options: { challenge: string }) {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  })
  const { x = "", y = "" } = publicKey.export({ format: "jwk" })
  const id = randomBytes(16)
  // The key in COSE form: an elliptic curve key for ES256.
  const cose = Buffer.concat([
    Buffer.from("a5010203262001215820", "hex"),
    Buffer.from(x, "base64url"),
    Buffer.from("225820", "hex"),
    Buffer.from(y, "base64url"),
  ])
  const { hostname, origin } = new URL(settings.origin)
  const authData = Buffer.concat([
    createHash("sha256").update(hostname).digest(),
    // Present, verified and with a key; then the counter and the model.
    Buffer.from([0x45, 0, 0, 0, 0]),
    Buffer.alloc(16),
    Buffer.from([0, id.length]),
    id,
    cose,
  ])
  // {"fmt": "none", "attStmt": {}, "authData": ...} in CBOR.
  const attestation = Buffer.concat([
    Buffer.from([0xa3, 0x63]),
    Buffer.from("fmt"),
    Buffer.from([0x64]),
    Buffer.from("none"),
    Buffer.from([0x67]),
    Buffer.from("attStmt"),
    Buffer.from([0xa0, 0x68]),
    Buffer.from("authData"),
    Buffer.from([0x58, authData.length]),
    authData,
  ])
  const clientData = (type: string, challenge: string) =>
    Buffer.from(JSON.stringify({ type, challenge, origin }))
  const credential = {
    id: id.toString("base64url"),
    rawId: id.toString("base64url"),
    type: "public-key",
    clientExtensionResults: {},
  }
  const created = {
    ...credential,
    response: {
      attestationObject: attestation.toString("base64url"),
      clientDataJSON: clientData("webauthn.create", options.challenge).toString(
        "base64url"
      ),
      transports: ["internal"],
    },
  }

  const signIn = ({ challenge }: { challenge: string }) => {
    const data = clientData("webauthn.get", challenge)
    const about = Buffer.concat([
      createHash("sha256").update(hostname).digest(),
      // Present and verified; then the counter.
      Buffer.from([0x05, 0, 0, 0, 0]),
    ])
    const signed = Buffer.concat([
      about,
      createHash("sha256").update(data).digest(),
    ])
    return {
      ...credential,
      response: {
        authenticatorData: about.toString("base64url"),
        clientDataJSON: data.toString("base64url"),
        signature: sign("sha256", signed, privateKey).toString("base64url"),
      },
    }
  }
  return { created, signIn }
}
