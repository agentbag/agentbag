import { z } from "zod"
import { readSigningKey } from "./bot-signature"
import { DEFAULT_EDITION } from "./default-edition"
import { EDITIONS, isSelfHosted } from "./edition"

const Required = z.string("is not set")

/** Billing needs all of them, or none: then it is not available. */
const WHOP_NAMES = [
  "WHOP_API_KEY",
  "WHOP_WEBHOOK_SECRET",
  "WHOP_ACCOUNT_ID",
  "WHOP_PRODUCT_ID",
  "WHOP_PLAN_MONTHLY_ID",
  "WHOP_PLAN_YEARLY_ID",
] as const

/** The Max plan needs all of these as well, or none: then it is not for sale. */
const WHOP_MAX_NAMES = [
  "WHOP_MAX_PRODUCT_ID",
  "WHOP_MAX_PLAN_MONTHLY_ID",
  "WHOP_MAX_PLAN_YEARLY_ID",
] as const

const Environment = z
  .object({
    NODE_ENV: z.string().optional(),
    AGENTBAG_EDITION: z
      .enum(EDITIONS, `is neither ${EDITIONS.join(" nor ")}`)
      .default(DEFAULT_EDITION),
    DATABASE_URL: Required,
    BETTER_AUTH_SECRET: Required.min(32, "needs at least 32 characters"),
    BETTER_AUTH_URL: Required.pipe(
      z.url({ protocol: /^https?$/, error: "is not a web address" })
    ),
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce
      .number()
      .pipe(z.int().min(1).max(65_535, "is not a port"))
      .default(587),
    SMTP_USER: z.string().optional(),
    SMTP_PASSWORD: z.string().optional(),
    MAIL_FROM: z.string().optional(),
    TURNSTILE_SECRET_KEY: z.string().optional(),
    LATEST_CLIENT_VERSION: z.string().optional(),
    SIGNUP: z
      .enum(["open", "closed"], "is neither open nor closed")
      .default("closed"),
    // At least one full bag.
    ACCOUNT_STORAGE_MB: z.coerce
      .number()
      .pipe(z.int().min(25).max(1_000_000, "is not a size in megabytes"))
      .default(1024),
    WHOP_API_KEY: z.string().optional(),
    WHOP_WEBHOOK_SECRET: z.string().optional(),
    WHOP_ACCOUNT_ID: z.string().optional(),
    WHOP_PRODUCT_ID: z.string().optional(),
    WHOP_PLAN_MONTHLY_ID: z.string().optional(),
    WHOP_PLAN_YEARLY_ID: z.string().optional(),
    WHOP_MAX_PRODUCT_ID: z.string().optional(),
    WHOP_MAX_PLAN_MONTHLY_ID: z.string().optional(),
    WHOP_MAX_PLAN_YEARLY_ID: z.string().optional(),
    WHOP_SANDBOX: z.enum(["0", "1"], "is neither 1 nor 0").optional(),
    SKILLS_FROM_GITHUB: z
      .enum(["on", "off"], "is neither on nor off")
      .optional(),
    MCP_PICTURES: z.enum(["on", "off"], "is neither on nor off").optional(),
    MCP_REGISTRY_URL: z
      .url({ protocol: /^https?$/, error: "is not a web address" })
      .default("https://registry.modelcontextprotocol.io"),
    BOT_SIGNING_KEY: z
      .string()
      .refine(
        (text) => readSigningKey(text) !== null,
        "is not an Ed25519 private key (PKCS #8, DER) in base64"
      )
      .optional(),
  })
  .refine((env) => !env.SMTP_HOST || env.MAIL_FROM, {
    path: ["MAIL_FROM"],
    error: "is not set, and SMTP_HOST is",
  })
  .refine((env) => !env.SMTP_USER === !env.SMTP_PASSWORD, {
    path: ["SMTP_PASSWORD"],
    error: "and SMTP_USER must be set together",
  })
  .superRefine((env, context) => {
    const refuse = (name: string, message: string) =>
      context.addIssue({ code: "custom", path: [name], message })
    const sellsMax = WHOP_MAX_NAMES.some((name) => env[name])
    const missing = WHOP_NAMES.filter((name) => !env[name])
    if (missing.length < WHOP_NAMES.length || sellsMax) {
      for (const name of missing) {
        refuse(name, "is not set, and other WHOP settings are")
      }
    }
    if (!sellsMax) return
    for (const name of WHOP_MAX_NAMES) {
      if (!env[name])
        refuse(name, "is not set, and other WHOP_MAX settings are")
    }
    // One plan of Whop under two names would sell Max at the price of Pro.
    const names = [
      "WHOP_PLAN_MONTHLY_ID",
      "WHOP_PLAN_YEARLY_ID",
      "WHOP_MAX_PLAN_MONTHLY_ID",
      "WHOP_MAX_PLAN_YEARLY_ID",
    ] as const
    names.forEach((name, index) => {
      const same = names.slice(0, index).find((each) => env[each] === env[name])
      if (env[name] && same) refuse(name, `is the same as ${same}`)
    })
  })

type Environment = z.infer<typeof Environment>

function whopSettings(env: Environment) {
  if (
    !env.WHOP_API_KEY ||
    !env.WHOP_WEBHOOK_SECRET ||
    !env.WHOP_ACCOUNT_ID ||
    !env.WHOP_PRODUCT_ID ||
    !env.WHOP_PLAN_MONTHLY_ID ||
    !env.WHOP_PLAN_YEARLY_ID
  ) {
    return null
  }
  return {
    apiKey: env.WHOP_API_KEY,
    webhookSecret: env.WHOP_WEBHOOK_SECRET,
    accountId: env.WHOP_ACCOUNT_ID,
    productId: env.WHOP_PRODUCT_ID,
    variants: {
      monthly: env.WHOP_PLAN_MONTHLY_ID,
      yearly: env.WHOP_PLAN_YEARLY_ID,
    },
    /** `null` while Max is not for sale. */
    max:
      env.WHOP_MAX_PRODUCT_ID &&
      env.WHOP_MAX_PLAN_MONTHLY_ID &&
      env.WHOP_MAX_PLAN_YEARLY_ID
        ? {
            productId: env.WHOP_MAX_PRODUCT_ID,
            variants: {
              monthly: env.WHOP_MAX_PLAN_MONTHLY_ID,
              yearly: env.WHOP_MAX_PLAN_YEARLY_ID,
            },
          }
        : null,
    sandbox: env.WHOP_SANDBOX === "1",
  }
}

/** Reads the server's settings, or says which variable is missing or wrong. */
export function readSettings(environment: NodeJS.ProcessEnv) {
  const selfHosted = isSelfHosted(environment)
  // Compose passes a variable that is not in `.env` on as an empty text. Billing
  // is not part of a self-hosted server, whatever its environment says.
  const filled = Object.fromEntries(
    Object.entries(environment).filter(
      ([name, value]) =>
        value !== "" && !(selfHosted && name.startsWith("WHOP_"))
    )
  )
  const result = Environment.safeParse(filled)
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join(".")} ${issue.message}`
    )
    throw new Error(`The server cannot start: ${problems.join("; ")}`)
  }
  const env = result.data
  return {
    production: env.NODE_ENV === "production",
    databaseUrl: env.DATABASE_URL,
    authSecret: env.BETTER_AUTH_SECRET,
    /** Where the site is reached, without a trailing slash. */
    origin: new URL(env.BETTER_AUTH_URL).origin,
    smtp:
      env.SMTP_HOST && env.MAIL_FROM
        ? {
            host: env.SMTP_HOST,
            port: env.SMTP_PORT,
            from: env.MAIL_FROM,
            auth:
              env.SMTP_USER && env.SMTP_PASSWORD
                ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD }
                : undefined,
          }
        : null,
    turnstileSecretKey: env.TURNSTILE_SECRET_KEY ?? null,
    latestClientVersion: env.LATEST_CLIENT_VERSION ?? null,
    /** What only the self-hosted edition lets its owner choose, or `null`. */
    selfHosted: selfHosted
      ? {
          /** Whether others may sign up once there is an account. */
          signUpOpen: env.SIGNUP === "open",
          accountBytes: env.ACCOUNT_STORAGE_MB * 1024 * 1024,
        }
      : null,
    /** `null` while billing is not set up. */
    whop: whopSettings(env),
    /** Whether skills may be read from GitHub. */
    skillsFromGitHub: env.SKILLS_FROM_GITHUB !== "off",
    /** Whether the pictures of MCP servers may be read from their makers. */
    mcpPictures: env.MCP_PICTURES !== "off",
    /** `null` when it was set to nothing: then there is no MCP catalogue. */
    mcpRegistryUrl:
      environment.MCP_REGISTRY_URL === ""
        ? null
        : env.MCP_REGISTRY_URL.replace(/\/+$/, ""),
    /** Signs the requests to other sites. `null`: they are not signed. */
    botSigningKey: env.BOT_SIGNING_KEY
      ? readSigningKey(env.BOT_SIGNING_KEY)
      : null,
  }
}

export const settings = readSettings(process.env)
