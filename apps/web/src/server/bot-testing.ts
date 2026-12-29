import { verify } from "web-bot-auth"
import { verifierFromJWK } from "web-bot-auth/crypto"
import { botKeysResponse } from "./bot-auth"

export type Asked = { url: string; headers: NodeJS.Dict<string | string[]> }

/**
 * What a site does that gets such a request: it looks the key up in our
 * directory and checks the signature, with a package that shares no code with
 * ours. Throws when the request is not signed, or not for this address.
 */
export async function checkSignature({ url, headers }: Asked) {
  const { keys }: { keys: JsonWebKey[] } = await botKeysResponse().json()
  const known = await Promise.all(keys.map((key) => verifierFromJWK(key)))
  const request = new Request(url, {
    headers: Object.entries(headers).map(([name, value]) => [
      name,
      String(value),
    ]),
  })
  return verify(request, {
    resolver: ({ keyid }) => known.find((key) => key.keyid === keyid),
    requiredComponents: ["@authority", "signature-agent"],
    requiredParameters: ["nonce", "alg"],
    maxAge: 60,
  })
}
