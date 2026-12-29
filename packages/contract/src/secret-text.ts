/*
 * How a secret is recognised in text. Internal: the package exports only
 * `scanForSecrets` and `SecretFinding`, from `secrets.ts`.
 */

export type SecretFinding = { rule: string; line: number }

type Match = { rule: string; index: number }

// Not inside a longer word, except after an escaped line end ("\n" in JSON).
const EDGE = String.raw`(?:(?<![A-Za-z0-9_-])|(?<=\\[nrt]))`

/**
 * Formats that are recognised by themselves. `random` marks a prefix that also
 * starts ordinary names, so the rest has to look random. A pattern with a group
 * is judged by the group: the number before it may be any.
 */
const FORMATS: { rule: string; pattern: RegExp; random?: true }[] = [
  {
    rule: "aws-access-key",
    pattern: format("(?:AKIA|ASIA)[A-Z2-7]{16}(?![A-Za-z0-9])"),
  },
  {
    rule: "github-token",
    pattern: format("(?:gh[pousr]_[A-Za-z0-9_]{36,}|github_pat_\\w{50,})"),
  },
  { rule: "sk-key", pattern: format("sk-[A-Za-z0-9_-]{20,}"), random: true },
  { rule: "sk-key", pattern: format("sk_[0-9a-f]{32,}(?![A-Za-z0-9])") },
  {
    rule: "slack-token",
    pattern: format("(?:xox[a-z]|xapp)-[A-Za-z0-9-]{20,}"),
    random: true,
  },
  {
    rule: "slack-webhook",
    pattern:
      /hooks\.slack\.com\/(?:services|workflows|triggers)\/[TE]\w{6,}\/\w{6,}(?:\/\d{6,})?\/\w{20,}/g,
  },
  {
    rule: "discord-webhook",
    pattern:
      /discord(?:app)?\.com\/api\/(?:v\d{1,3}\/)?webhooks\/\d{15,22}\/([\w-]{50,})/g,
  },
  {
    rule: "telegram-token",
    pattern: format("(?:bot)?\\d{8,16}:(A[\\w-]{34})(?![\\w-])"),
    random: true,
  },
  {
    rule: "stripe-key",
    pattern: format("[rs]k_(?:live|test)_[A-Za-z0-9]{16,}"),
  },
  { rule: "google-api-key", pattern: format("AIza[\\w-]{35}(?![\\w-])") },
  { rule: "npm-token", pattern: format("npm_[A-Za-z0-9]{36}(?![A-Za-z0-9])") },
  {
    rule: "service-token",
    pattern: format(
      "(?:glpat-|hf_|ntn_|lin_api_|lin_oauth_|figd_|sbp_|dop_v1_|shpat_|xai-|gsk_|pplx-|tvly-|whsec_|GOCSPX-|pypi-|SG\\.|ATATT|ya29\\.|sb_secret_|r8_|hvs\\.|dckr_pat_|sntrys_)[\\w.-]{20,}"
    ),
    random: true,
  },
  {
    rule: "service-token",
    pattern: format(
      "(?:(?:fc-|dapi)[0-9a-f]{32}|lsv2_[a-z]{2}_[0-9a-f]{32}(?:_[0-9a-f]+)?|pat[A-Za-z0-9]{14}\\.[0-9a-f]{64}|ctx7sk-[0-9a-f-]{36})(?![A-Za-z0-9])"
    ),
  },
  { rule: "private-key", pattern: format("AGE-SECRET-KEY-[0-9A-Z-]{40,}") },
  {
    rule: "jwt",
    pattern: format("eyJ[\\w-]{10,}\\.eyJ[\\w-]{10,}\\.[\\w-]{20,}"),
  },
]

function format(source: string): RegExp {
  return new RegExp(EDGE + source, "g")
}

// The opening line is not enough, since documentation quotes it: key text has
// to follow, after the headers some formats have.
const PRIVATE_KEY =
  /-----BEGIN (?:[A-Z0-9]+ ){0,3}PRIVATE KEY(?: BLOCK)?-----(?:(?!-----END)[\s\S]){0,300}?[A-Za-z0-9+/]{40}/g

const URL_PASSWORD =
  /[a-z][a-z0-9+.-]{0,20}:\/\/[^\s:/@"'<>]{0,100}:([^\s/@"'<>]{8,200})@/gi

// What stands between a name and its value: "=" or ":", a space, or the comma
// of an argument list ("--api-key", "value").
const BETWEEN = String.raw`["'\`\]]{0,2}(?:[ \t]{0,20}(?:=>|:=|[:=])[ \t]{0,20}|[ \t]{1,4}|[ \t]{0,20},\s{0,80}(?=["']))`

const NAMED_VALUE = new RegExp(
  String.raw`(?:key|token|secret|password|passwd|passphrase|credential|authorization|auth)s?${BETWEEN}["'\`]?(?:(?:bearer|basic|token)[ \t]+)?([A-Za-z0-9+/_=.~-]{20,})`,
  "gi"
)

/** A password may hold any character, so its end is its quote or a space. */
const NAMED_PASSWORD = new RegExp(
  String.raw`(?:password|passwd|passphrase|pwd|pass)${BETWEEN}(?:"([^"\r\n]{10,200})"|'([^'\r\n]{10,200})'|([^\s"'\`,;(){}[\]<>]{10,200}))`,
  "gi"
)

/** "key" alone names cache keys and object keys too, so it needs a companion. */
const SECRET_KEY_NAME =
  /(?:api|access|secret|private|auth|service|signing|encryption|master|client|account|app|admin|session|deploy|license|webhook|shared)[_.-]?keys?$/i
const SECRET_KEY_VARIABLE = /^[A-Z][A-Z0-9_]*_KEYS?$/
const HARMLESS_NAME =
  /(?:(?:public|cache)[_.-]?key|(?:next|page|continuation)[_.-]?token)s?$/i

/** Names that say "secret" so clearly that even a UUID next to them is one. */
const STRONG_NAME =
  /(?:(?:api|access|secret|private|auth|service|license)[_.-]?keys?|(?:api|access|auth|bearer|refresh|bot)[_.-]?tokens?|secrets?|password|passwd|passphrase)$/i
const TOKEN_VARIABLE = /^[A-Z][A-Z0-9_]*_TOKEN$/

/** Values that nobody would use as a real secret. */
const PLACEHOLDER =
  /(.)\1{7}|x{4}|\*{3}|\.{3}|example|placeholder|your[-_]|changeme|redacted|1234567890|0123456789|abcdefgh|abc123|eyJzdWIiOiIxMjM0NTY3ODkw/i
const HASH = /^sha\d{3}[-:]/i
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
/** Variables, templates and the rules that a password has to match. */
const NOT_A_PASSWORD =
  /\s|\$[{(]|\{\{|^<|^[$%][A-Za-z_]\w*%?$|\(\?|\[\^?(?:a-z|A-Z|0-9)|\\[dws]/
const EXAMPLE_PASSWORD =
  /p[a@4][s5$]{2}|s[e3]c(?:r[e3]t|ur[e3])|chang[e3]|hunter2/i

/** Whether a word holds a key of a known format. */
export function looksLikeFormat(word: string): boolean {
  return word.length >= 16 && knownFormats(word).length > 0
}

function knownFormats(text: string): Match[] {
  const known: Match[] = []
  for (const { rule, pattern, random } of FORMATS)
    for (const { 0: whole, 1: value = whole, index } of text.matchAll(pattern))
      if (!PLACEHOLDER.test(value) && (!random || looksRandom(value)))
        known.push({ rule, index })
  return known
}

export function scanText(text: string): SecretFinding[] {
  const known = knownFormats(text)
  for (const { index } of text.matchAll(PRIVATE_KEY))
    known.push({ rule: "private-key", index })
  for (const { 1: password = "", index } of text.matchAll(URL_PASSWORD))
    if (looksRandom(password)) known.push({ rule: "url-password", index })

  const named: Match[] = []
  for (const match of text.matchAll(NAMED_VALUE)) {
    const { 0: whole, 1: value = "", index } = match
    if (HASH.test(value)) continue
    const isUuid = UUID.test(value)
    if (isUuid ? PLACEHOLDER.test(value) : !looksRandom(value)) continue
    const name = nameAt(text, index, whole)
    if (!isSecretName(name)) continue
    if (isUuid && !STRONG_NAME.test(name) && !TOKEN_VARIABLE.test(name))
      continue
    // A plain list may hold a word and a hash; only a flag names what follows.
    const isListed = whole.slice(0, -value.length).includes(",")
    if (isListed && !name.startsWith("-")) continue
    named.push({ rule: "named-secret", index })
  }
  for (const match of text.matchAll(NAMED_PASSWORD)) {
    const { 0: whole, index } = match
    const value = match[1] ?? match[2] ?? match[3] ?? ""
    if (!looksLikePassword(value)) continue
    const between = whole.slice(0, whole.lastIndexOf(value))
    if (/[:=]/.test(between) || nameAt(text, index, whole).startsWith("-"))
      named.push({ rule: "named-secret", index })
  }

  const found = withLines(text, known)
  // A line with a known format is reported once, under that format's rule.
  const lines = new Set(found.map(({ line }) => line))
  return [
    ...found,
    ...withLines(text, named).filter(({ line }) => !lines.has(line)),
  ]
}

/** The whole name that a match of NAMED_VALUE ends, such as `my_api_key`. */
function nameAt(text: string, index: number, match: string): string {
  const start = text.slice(Math.max(0, index - 40), index)
  const before = /[A-Za-z0-9_.-]*$/.exec(start)?.[0] ?? ""
  return before + (/^[a-z]+/i.exec(match)?.[0] ?? "")
}

/** Password managers mix every kind of character, symbols too. */
function looksLikePassword(value: string): boolean {
  return (
    /[!@#$%^&*+=?~|]/.test(value) &&
    [/[a-z]/, /[A-Z]/, /\d/].every((kind) => kind.test(value)) &&
    averageRun(value) < 2.5 &&
    new Set(value).size >= 6 &&
    !PLACEHOLDER.test(value) &&
    !NOT_A_PASSWORD.test(value) &&
    !EXAMPLE_PASSWORD.test(value)
  )
}

function isSecretName(name: string): boolean {
  if (HARMLESS_NAME.test(name)) return false
  if (!/keys?$/i.test(name)) return true
  return SECRET_KEY_NAME.test(name) || SECRET_KEY_VARIABLE.test(name)
}

/**
 * Whether text looks generated rather than written: it changes between lower
 * case, upper case and digits every few characters, or has digits all over.
 */
function looksRandom(value: string): boolean {
  if (PLACEHOLDER.test(value) || new Set(value).size < 6) return false
  const mixesAll = [/[a-z]/, /[A-Z]/, /\d/].every((kind) => kind.test(value))
  if (mixesAll && averageRun(value) < 2.2) return true
  // Between separators, since names are often joined from several words.
  return value.split(/[^A-Za-z0-9]+/).some((part) => {
    if (part.length < 10) return false
    if (/^[0-9a-f]{32,}$/i.test(part)) return true
    const numbers = part.match(/\d+/g) ?? []
    return numbers.length >= 3 || averageRun(part) < 3.5
  })
}

/**
 * Whether a whole argument, or one part of an address, is a key of no known
 * format. Stricter than `looksRandom`, since no name next to it says so: paths,
 * file names, package versions and names joined from words are not.
 */
export function looksGenerated(text: string): boolean {
  if (text.length < 20 || !/^[\w.~%+=/-]+$/.test(text)) return false
  if (/^[./~]/.test(text) || /\.[A-Za-z][A-Za-z0-9]{0,4}$/.test(text))
    return false
  if (/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(text)) return true
  return text.split(/[^A-Za-z0-9]+/).some((part) => {
    if (part.length < 10) return false
    if (/^[0-9a-f]{32,}$/i.test(part)) return true
    const numbers = part.match(/\d+/g)?.length ?? 0
    return numbers >= (part.length < 20 ? 3 : 2) || averageRun(part) < 2.6
  })
}

/** How long the pieces of one kind are: long in "Words12", short in "aX9b". */
export function averageRun(text: string): number {
  const runs = text.match(/[A-Z]?[a-z]+|[A-Z]+|\d+/g) ?? []
  return runs.join("").length / runs.length
}

function withLines(text: string, matches: Match[]): SecretFinding[] {
  let line = 1
  let lineEnd = text.indexOf("\n")
  return matches
    .sort((a, b) => a.index - b.index)
    .map(({ rule, index }) => {
      while (lineEnd >= 0 && lineEnd < index) {
        line++
        lineEnd = text.indexOf("\n", lineEnd + 1)
      }
      return { rule, line }
    })
}
