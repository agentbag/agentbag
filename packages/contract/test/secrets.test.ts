import { describe, expect, test } from "vitest"
import { scanForSecrets } from "../src/index.ts"
import { $, BASE32, BASE62, fake, fakePassword, fakeUuid, HEX } from "./fake.ts"

const utf8 = (text: string) => new TextEncoder().encode(text)

function utf16(text: string, bigEndian: boolean, mark: boolean): Uint8Array {
  const source = mark ? `\ufeff${text}` : text
  const bytes = new Uint8Array(source.length * 2)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < source.length; i++)
    view.setUint16(i * 2, source.charCodeAt(i), !bigEndian)
  return bytes
}

const scan = (text: string, path?: string) => scanForSecrets(utf8(text), path)

const base64url = (value: unknown) =>
  btoa(JSON.stringify(value)).replaceAll("=", "")
const jwt = (payload: object) =>
  `${base64url({ alg: "HS256", typ: "JWT" })}.${base64url(payload)}.${fake(43)}`

const pem = (kind: string, separator = "\n") =>
  [
    `-----BEGIN ${kind}-----`,
    fake(64),
    fake(64, BASE62, 8),
    `-----END ${kind}-----`,
  ].join(separator)

const SAMPLES: [rule: string, name: string, text: string][] = [
  ["aws-access-key", "AWS", `AKIA${fake(16, BASE32)}`],
  ["github-token", "GitHub classic", `ghp_${fake(36)}`],
  ["github-token", "GitHub app", `ghs_${fake(36)}`],
  ["github-token", "GitHub fine-grained", `github_pat_${fake(22)}_${fake(59)}`],
  ["sk-key", "OpenAI project", `sk-proj-${fake(60)}`],
  ["sk-key", "OpenAI old style", `sk-${fake(48)}`],
  ["sk-key", "Anthropic", `sk-ant-api03-${fake(93)}-AA`],
  ["sk-key", "OpenRouter", `sk-or-v1-${fake(64, HEX)}`],
  [
    "slack-token",
    "Slack bot",
    `xoxb-${fake(12, "2468")}-${fake(12, "1357")}-${fake(24)}`,
  ],
  [
    "slack-webhook",
    "Slack webhook",
    `https://hooks.slack.com/services/T${fake(8, BASE32)}/B${fake(8, BASE32)}/${fake(24)}`,
  ],
  [
    "slack-webhook",
    "Slack workflow",
    `https://hooks.slack.com/triggers/T${fake(8, BASE32)}/${fake(13, "2468")}/${fake(32, HEX)}`,
  ],
  [
    "discord-webhook",
    "Discord webhook",
    `https://discord.com/api/webhooks/1234567890123456789/${fake(68)}`,
  ],
  [
    "discord-webhook",
    "Discord webhook, old address",
    `https://canary.discordapp.com/api/v10/webhooks/${fake(18, "2468")}/${fake(68)}`,
  ],
  ["telegram-token", "Telegram", `bot 1234567890:AA${fake(33)}`],
  [
    "telegram-token",
    "Telegram address",
    `https://api.telegram.org/bot${fake(10, "2468")}:AA${fake(33)}/getMe`,
  ],
  ["stripe-key", "Stripe live", `sk_live_${fake(24)}`],
  ["stripe-key", "Stripe or Clerk test", `sk_test_${fake(42)}`],
  ["sk-key", "ElevenLabs", `sk_${fake(48, HEX)}`],
  ["stripe-key", "Stripe restricted", `rk_test_${fake(24)}`],
  ["google-api-key", "Google", `AIza${fake(35)}`],
  ["npm-token", "npm", `npm_${fake(36)}`],
  ["service-token", "GitLab", `glpat-${fake(20)}`],
  ["service-token", "Hugging Face", `hf_${fake(34)}`],
  ["service-token", "Notion", `ntn_${fake(46)}`],
  ["service-token", "Atlassian", `ATATT3xFfGF0${fake(60)}`],
  ["service-token", "Google OAuth", `ya29.${fake(80)}`],
  ["service-token", "Supabase", `sb_secret_${fake(31)}`],
  ["service-token", "Replicate", `r8_${fake(37)}`],
  ["service-token", "Firecrawl", `fc-${fake(32, HEX)}`],
  ["service-token", "Databricks", `dapi${fake(32, HEX)}`],
  ["service-token", "Vault", `hvs.${fake(90)}`],
  ["service-token", "Docker", `dckr_pat_${fake(27)}`],
  ["service-token", "Linear", `lin_api_${fake(40)}`],
  ["service-token", "Linear OAuth", `lin_oauth_${fake(40)}`],
  ["service-token", "Airtable", `pat${fake(14)}.${fake(64, HEX)}`],
  ["service-token", "Sentry", `sntrys_${fake(80)}`],
  ["service-token", "LangSmith", `lsv2_pt_${fake(32, HEX)}_${fake(10, HEX)}`],
  ["service-token", "Context7", `ctx7sk-${fakeUuid()}`],
  ["private-key", "age", `AGE-SECRET-KEY-1${fake(58, BASE32)}`],
  ["jwt", "JWT", jwt({ sub: "u_1", role: "admin" })],
  ["private-key", "PKCS 8 key", pem("PRIVATE KEY")],
  ["private-key", "OpenSSH key", pem("OPENSSH PRIVATE KEY")],
  ["private-key", "PGP key", pem("PGP PRIVATE KEY BLOCK")],
  [
    "private-key",
    "key inside JSON",
    `{"k": "${pem("RSA PRIVATE KEY", "\\n")}"}`,
  ],
  [
    "url-password",
    "database address",
    `postgres://app:${fake(20)}@db.example.com/app`,
  ],
  ["named-secret", "shell variable", `export SERVICE_TOKEN="${fake(32)}"`],
  ["named-secret", "JSON field", `"clientSecret": "${fake(32)}"`],
  ["named-secret", "YAML field", `api_key: ${fake(32, HEX)}`],
  ["named-secret", "header", `-H "Authorization: Bearer ${fake(40)}"`],
  ["named-secret", "flag", `run --api-key ${fake(32)}`],
  [
    "named-secret",
    "AWS secret",
    `aws_secret_access_key = ${fake(20)}/${fake(19)}`,
  ],
  ["named-secret", "UUID as API key", `EXA_API_KEY=${fakeUuid()}`],
  ["named-secret", "UUID in JSON", `"apiKey": "${fakeUuid()}"`],
  ["named-secret", "UUID as secret", `client_secret: ${fakeUuid()}`],
  ["named-secret", "UUID as password", `password = "${fakeUuid()}"`],
  ["named-secret", "UUID as access token", `ACCESS_TOKEN=${fakeUuid()}`],
  [
    "named-secret",
    "UUID in .npmrc",
    `//registry.npmjs.org/:_authToken=${fakeUuid()}`,
  ],
  ["named-secret", "JSON arguments", `"args": ["--api-key", "${fake(32)}"]`],
  ["named-secret", "hex in arguments", `['--token','${fake(32, HEX)}']`],
  ["named-secret", "password", `DB_PASSWORD="${fakePassword(20)}"`],
  ["named-secret", "password with $", `PGPASS='${fakePassword(12, "$@")}'`],
  ["named-secret", "bare password", `password: ${fakePassword(16, "!#%^")}`],
  ["named-secret", "password flag", `run --password '${fakePassword(16)}'`],
]

describe("the scanner catches", () => {
  test.each(SAMPLES)("%s: %s", (rule, _, sample) => {
    const text = `# Übersicht\n\n${sample}\nmore text\n`
    const found = [{ rule, line: 3 }]
    expect(scan(text)).toEqual(found)
    expect(scan(text.replaceAll("\n", "\r\n"))).toEqual(found)
    expect(scanForSecrets(utf8(`\ufeff${text}`))).toEqual(found)
    for (const bigEndian of [false, true])
      for (const mark of [false, true])
        expect(scanForSecrets(utf16(text, bigEndian, mark))).toEqual(found)
  })

  test("every line that holds a secret", () => {
    const token = `ghp_${fake(36)}`
    expect(scan(`${token}\n${token} ${token}\nx\n${token}`)).toEqual([
      { rule: "github-token", line: 1 },
      { rule: "github-token", line: 2 },
      { rule: "github-token", line: 4 },
    ])
  })

  test("an argument list that has one argument on each line", () => {
    const text = `"args": [\n  "--token",\n  "${fake(32, HEX)}"\n]`
    expect(scan(text)).toEqual([{ rule: "named-secret", line: 2 }])
    expect(scan(text.replaceAll("\n", "\r\n"))).toHaveLength(1)
  })

  test("a key in UTF-16 text that is mostly not latin", () => {
    const text = `${"説明".repeat(300)}\nghp_${fake(36)}`
    for (const bigEndian of [false, true])
      expect(scanForSecrets(utf16(text, bigEndian, false))).toHaveLength(1)
  })

  test("a key in text of an old encoding or with a stray NUL", () => {
    const key = utf8(`\nghp_${fake(36)}\n`)
    const legacy = new Uint8Array(600).fill(0xe4)
    expect(scanForSecrets(new Uint8Array([...legacy, ...key]))).toHaveLength(1)
    const text = utf8("plain text ".repeat(10))
    expect(scanForSecrets(new Uint8Array([...text, 0, ...key]))).toHaveLength(1)
  })
})

const ORDINARY: [name: string, text: string][] = [
  [
    "skill text",
    `---
name: api-client
description: Use when calling the billing API. Covers tokens, secrets and keys.
---
Set \`API_KEY\` before you start. The access token lasts 15 minutes; the
password must have at least 12 characters. Never print a secret: use the
key-management-service-client-library instead.

\`\`\`ts
const token = process.env.SERVICE_ACCESS_TOKEN
const apiKey = await secretsManager.getSecretValueForEnvironment("prod")
const secret = crypto.randomBytes(32).toString("base64url")
const accessToken = OAuth2ClientCredentialsFlow.requestAccessToken
client({ auth_token: options.authentication.accessTokenProvider })
\`\`\`
`,
  ],
  ["a UUID next to a token", "token: 550e8400-e29b-41d4-a716-446655440000"],
  ["a placeholder", `API_KEY="${$("SERVICE_API_KEY_FOR_PRODUCTION_2")}"`],
  [
    "a header placeholder",
    `Authorization: Bearer ${$("GITHUB_PERSONAL_TOKEN")}`,
  ],
  ["a variable", "API_TOKEN=$MY_SERVICE_TOKEN_NUMBER_12345"],
  ["a template", "api_key: {{ secrets.PRODUCTION_API_KEY_V2 }}"],
  [
    "an invented key",
    "ANTHROPIC_API_KEY=sk-ant-api03-your-key-goes-here-12345",
  ],
  ["a masked key", `OPENAI_API_KEY=sk-${"x".repeat(48)}`],
  ["a masked token", `ghp_${"x".repeat(36)}`],
  ["AWS's own example", `aws_access_key_id = AKIA${"IOSFODNN7"}EXAMPLE`],
  ["class names", ".sk-loading-spinner-container-wrapper-2 { top: 0 }"],
  ["words that end in sk", "task-3f786850e387550fdab836ed7e6dc881de23001b"],
  ["a local address", "postgres://postgres:postgres@localhost:5432/app"],
  ["an address in the docs", "postgres://user:password@host:5432/db"],
  [
    "talk about private keys",
    "Search for `-----BEGIN PRIVATE KEY-----` and `-----END PRIVATE KEY-----`.",
  ],
  [
    "a public key",
    `-----BEGIN PUBLIC KEY-----\n${fake(64)}\n-----END PUBLIC KEY-----`,
  ],
  ["a cache key", `key: node-modules-${fake(40, HEX)}`],
  ["a checksum", `sha256: ${fake(64, HEX)}`],
  ["a commit", `Fixed in ${fake(40, HEX)}.`],
  ["a page token", `"nextPageToken": "${fake(40)}"`],
  ["an image", `![x](data:image/png;base64,${fake(400)})`],
  ["a model name", "token-limit: claude-opus-4-5-20251101-v1"],
  ["a bare UUID", `See ${fakeUuid()} and "sessionId": "${fakeUuid(9)}".`],
  ["a UUID as another key", `cacheKey: ${fakeUuid()}, key: ${fakeUuid(9)}`],
  ["a list of words and hashes", `["auth", "${fake(40, HEX)}"]`],
  ["flags without a value", '["--token", "--port", "8080", "--api-key"]'],
  ["an example password", 'password: "P@ssw0rd123!"'],
  ["a password variable", `DB_PASSWORD="${$("DB_PASSWORD_PROD_1")}!"`],
  ["a shell variable", 'DB_PASSWORD="$DB_PASSWORD_PROD_1"'],
  [
    "a password rule",
    `password: z.string().min(8).regex(/[A-Z]/)
"password": "^(?=.*[A-Z])(?=.*[0-9]).{12,}$"`,
  ],
  [
    "Slack's own example",
    `https://hooks.slack.com/services/T00000000/B00000000/${"X".repeat(24)}`,
  ],
]

const LOCKFILES: [name: string, text: string][] = [
  [
    "pnpm",
    `  '@octokit/auth-token@6.0.0':\n    resolution: {integrity: sha512-${fake(86)}==}`,
  ],
  [
    "npm",
    `"node_modules/js-tokens": {
  "resolved": "https://registry.npmjs.org/js-tokens/-/js-tokens-4.0.0.tgz",
  "integrity": "sha512-${fake(86)}=="\n}`,
  ],
  [
    "Yarn",
    `js-tokens@^4.0.0:
  resolved "https://registry.yarnpkg.com/js-tokens/-/js-tokens-4.0.0.tgz#${fake(40, HEX)}"
  integrity sha512-${fake(86)}==`,
  ],
  [
    "Yarn 4",
    `"js-tokens@npm:4.0.0":\n  checksum: 10c0/${fake(128, HEX)}\n  linkType: hard`,
  ],
  ["Bun", `"js-tokens": ["js-tokens@4.0.0", "", {}, "sha512-${fake(86)}=="],`],
  ["Cargo", `name = "secret"\nchecksum = "${fake(64, HEX)}"`],
  ["Go", `github.com/x/oauth v1.0.0 h1:${fake(43)}=`],
  [
    "uv",
    `{ url = "https://files.pythonhosted.org/packages/x/keyring-token-1.0.tar.gz", hash = "sha256:${fake(64, HEX)}" }`,
  ],
  ["skills", `"auth": {"source": "a/b", "computedHash": "${fake(64, HEX)}"}`],
  ["a hash next to a name", `"auth-token": "sha512-${fake(86)}=="`],
]

describe("the scanner passes", () => {
  test.each(ORDINARY)("%s", (_, text) => {
    expect(scan(text)).toEqual([])
    expect(scanForSecrets(utf16(text, false, true))).toEqual([])
  })

  test.each(LOCKFILES)("the hashes in a lockfile of %s", (_, text) => {
    expect(scan(text)).toEqual([])
  })

  test("a real binary file", () => {
    const binary = new Uint8Array(4096)
    let state = 1
    for (let i = 0; i < binary.length; i++) {
      state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0
      binary[i] = state >>> 16
    }
    binary.set(utf8(`ghp_${fake(36)}`), 1000)
    expect(scanForSecrets(binary)).toEqual([])
  })

  test("an empty file", () => {
    expect(scan("")).toEqual([])
  })
})

test("the path never changes the verdict", () => {
  const texts = [
    `SERVICE_TOKEN=${fake(40)}`,
    `{"auth": "${fake(64, HEX)}"}`,
    `auth-token ${fake(64, HEX)}`,
    `ghp_${fake(36)}`,
  ]
  for (const text of texts) {
    expect(scan(text)).toHaveLength(1)
    for (const path of [
      "skills/a/skills-lock.json",
      "skills/a/my.lock",
      "skills/a/block-lock.md",
      "skills/a/go.sum",
    ])
      expect(scan(text, path)).toEqual(scan(text))
  }
})

test.each([
  "a",
  "a-",
  "sk-",
  "token ",
  "-----BEGIN ",
  "-----BEGIN PRIVATE KEY-----",
  "eyJ",
  "a://b:",
  "a=${a=${",
  "token=",
  `token=${fake(20)} `,
  `token=${fake(20)}\n`,
  'password="',
  "password=a!",
  `password=${fakePassword(12)} `,
  "pass:'a",
  '"--token",\n   ',
  "--password ",
  "12345678:A",
  "discord.com/api/webhooks/123456789012345678/",
  "hooks.slack.com/services/T",
  "\"'`",
])("the scanner is fast on 512 KiB of %j", (shape) => {
  const bytes = utf8(shape.repeat(Math.ceil(524_288 / shape.length)))
  const started = performance.now()
  scanForSecrets(bytes)
  expect(performance.now() - started).toBeLessThan(1000)
})
