import {
  createHash,
  createPrivateKey,
  createPublicKey,
  type KeyObject,
  randomBytes,
  sign,
} from "node:crypto"

/*
 * The signatures of RFC 9421, used as draft-ietf-webbotauth-httpsig-protocol
 * says (Web Bot Auth). This file does without the server's settings, because
 * the publisher of the skill catalogue runs without them and signs too.
 */

/** A signature is of use to who picks it up for this long, in seconds. */
const REQUEST_LIFE = 60

/** The key in this text, or `null` when it holds no Ed25519 private key. */
export function readSigningKey(text: string) {
  try {
    const der = Buffer.from(text, "base64")
    const key = createPrivateKey({ key: der, format: "der", type: "pkcs8" })
    return key.asymmetricKeyType === "ed25519" ? key : null
  } catch {
    return null
  }
}

/** A component as it is written in the header, and what it stands for. */
type Component = [identifier: string, value: string]

/** The two headers of a signature over these, for RFC 9421 section 3.1. */
export function signatureHeaders(
  components: Component[],
  parameters: Record<string, string | number>,
  key: KeyObject,
  label = "sig1"
) {
  const written = Object.entries(parameters).map(([name, value]) =>
    typeof value === "number" ? `;${name}=${value}` : `;${name}="${value}"`
  )
  const names = components.map(([identifier]) => identifier).join(" ")
  const input = `(${names})${written.join("")}`
  const base = [...components, ['"@signature-params"', input]]
    .map(([identifier, value]) => `${identifier}: ${value}`)
    .join("\n")
  const signature = sign(null, Buffer.from(base), key).toString("base64")
  return {
    "signature-input": `${label}=${input}`,
    signature: `${label}=:${signature}:`,
  }
}

/** The public half of the key, named by its thumbprint (RFC 7638, RFC 8037). */
export function publicJwk(key: KeyObject) {
  const { x } = createPublicKey(key).export({ format: "jwk" })
  const members = { crv: "Ed25519", kty: "OKP", x }
  const kid = createHash("sha256")
    .update(JSON.stringify(members))
    .digest("base64url")
  return { ...members, kid, use: "sig" }
}

export const parametersFor = (key: KeyObject, tag: string, life: number) => {
  const created = Math.floor(Date.now() / 1000)
  return {
    created,
    expires: created + life,
    keyid: publicJwk(key).kid,
    alg: "ed25519",
    nonce: randomBytes(64).toString("base64"),
    tag,
  }
}

let hasFailed = false

/**
 * The headers that say who asks, for a request to this address and no other
 * host. None without a key, or when they cannot be made: the request matters
 * more than its signature.
 */
export function headersSignedBy(
  signer: () => { key: KeyObject | null; origin: string },
  url: URL
): Record<string, string> {
  try {
    const { key, origin } = signer()
    if (!key) return {}
    if (!origin.startsWith("https:")) {
      throw new Error("a verifier reads the key over https only")
    }
    // The newest draft writes `sig1="<address of the directory>"` here.
    // Cloudflare refuses that and takes only the plain text of the older draft,
    // which the newest still lets a verifier accept.
    const agent = `"${origin}"`
    return {
      "signature-agent": agent,
      ...signatureHeaders(
        [
          ['"@authority"', url.host],
          ['"signature-agent"', agent],
        ],
        parametersFor(key, "web-bot-auth", REQUEST_LIFE),
        key
      ),
    }
  } catch (error) {
    if (!hasFailed) {
      console.error("Requests to other sites are sent unsigned:", error)
    }
    hasFailed = true
    return {}
  }
}

/** The same for code that has only the environment, not the settings. */
export const headersSignedByEnvironment = (url: URL) =>
  headersSignedBy(() => {
    const { BOT_SIGNING_KEY: text, BETTER_AUTH_URL: address } = process.env
    if (!text) return { key: null, origin: "" }
    const key = readSigningKey(text)
    if (!key) throw new Error("BOT_SIGNING_KEY is not an Ed25519 private key")
    if (!address) throw new Error("BETTER_AUTH_URL is not set")
    return { key, origin: new URL(address).origin }
  }, url)
