const LOWER = "abcdefghijklmnopqrstuvwxyz"
const DIGITS = "0123456789"

export const HEX = `${DIGITS}abcdef`
export const BASE32 = `${LOWER.toUpperCase()}234567`
export const BASE62 = `${LOWER}${LOWER.toUpperCase()}${DIGITS}`

/**
 * Text that looks random and is the same on every run. Secrets in tests are
 * built from it, so no file holds anything a scanner would take for a key.
 */
export function fake(length: number, alphabet = BASE62, seed = 7): string {
  let state = seed
  let text = ""
  while (text.length < length) {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0
    text += alphabet[(state >>> 16) % alphabet.length]
  }
  return text
}

/** The placeholder of a variable, as text. */
export const $ = (name: string) => `\${${name}}`

export function fakeUuid(seed = 7): string {
  const hex = fake(32, HEX, seed)
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-")
}

/** A password as a password manager makes them, with symbols. */
export const fakePassword = (length: number, symbols = "!#%^&*?+") =>
  Array.from(fake(length), (char, i) =>
    i % 4 === 3 ? symbols[(i >> 2) % symbols.length] : char
  ).join("")
