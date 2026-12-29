import { createHash, randomBytes } from "node:crypto"

/** 32 random bytes as text. Only its hash is ever stored. */
export function newCredential() {
  return randomBytes(32).toString("base64url")
}

/** A plain hash is enough: a random credential cannot be guessed from it. */
export function hashCredential(credential: string) {
  return createHash("sha256").update(credential).digest("hex")
}
