import { createHash } from "node:crypto"
import {
  headersSignedBy,
  parametersFor,
  publicJwk,
  signatureHeaders,
} from "./bot-signature"
import { settings } from "./settings"

/*
 * Web Bot Auth: this server signs the requests it makes to other sites, and
 * publishes the key they are checked with. Without a key in BOT_SIGNING_KEY
 * nothing is signed and nothing is published.
 */

/** Where every verifier looks. The list of the site's addresses has it too. */
export const BOT_KEYS_PATH = "/.well-known/http-message-signatures-directory"

/** Longer than a copy of the answer may be kept, so none of them is expired. */
const DIRECTORY_LIFE = 24 * 60 * 60
const DIRECTORY_CACHE = 60 * 60

/** The headers that say who asks, for a request to this address. */
export const signedHeaders = (url: URL) =>
  headersSignedBy(
    () => ({ key: settings.botSigningKey, origin: settings.origin }),
    url
  )

/** The public key, in an answer that is signed with it. */
export function botKeysResponse() {
  const { botSigningKey: key, origin } = settings
  if (!key) return new Response(null, { status: 404 })
  const body = JSON.stringify({ keys: [publicJwk(key)] })
  const digest = createHash("sha256").update(body).digest("base64")
  const contentDigest = `sha-256=:${digest}:`
  return new Response(body, {
    headers: {
      "content-type": "application/http-message-signatures-directory+json",
      // Compressed on the way, it would no longer fit its digest.
      "cache-control": `public, max-age=${DIRECTORY_CACHE}, no-transform`,
      "content-digest": contentDigest,
      ...signatureHeaders(
        [
          // The host from the settings, not the one the request names: else a
          // copy of this site could have the key sign for its own address.
          ['"@authority";req', new URL(origin).host],
          ['"content-digest"', contentDigest],
        ],
        parametersFor(key, "http-message-signatures-directory", DIRECTORY_LIFE),
        key
      ),
    },
  })
}
