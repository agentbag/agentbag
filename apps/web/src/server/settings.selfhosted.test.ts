import { expect, test } from "vitest"
import { whySignUpIsClosed } from "./auth/sign-up"
import { clientAddress } from "./client-address"
import { readSettings } from "./settings"

const complete = {
  AGENTBAG_EDITION: "selfhosted",
  NODE_ENV: "production",
  DATABASE_URL: "postgres://127.0.0.1/none",
  BETTER_AUTH_SECRET: "x".repeat(32),
  BETTER_AUTH_URL: "https://bag.example.com",
}
const mail = { SMTP_HOST: "smtp.example.com", MAIL_FROM: "a@example.com" }

test("a self-hosted server starts with what every server needs", () => {
  expect(readSettings(complete).selfHosted).toEqual({
    signUpOpen: false,
    accountBytes: 1024 ** 3,
  })
  const chosen = { ...complete, SIGNUP: "open", ACCOUNT_STORAGE_MB: "200" }
  expect(readSettings(chosen).selfHosted).toEqual({
    signUpOpen: true,
    accountBytes: 200 * 1024 ** 2,
  })
})

test("a setting with a wrong value is named", () => {
  const read = (changes: object) => () =>
    readSettings({ ...complete, ...changes })
  expect(read({ SIGNUP: "yes" })).toThrow("SIGNUP is neither open nor closed")
  expect(read({ SKILLS_FROM_GITHUB: "no" })).toThrow(
    "SKILLS_FROM_GITHUB is neither on nor off"
  )
  expect(read({ ACCOUNT_STORAGE_MB: "1 GB" })).toThrow("ACCOUNT_STORAGE_MB")
  expect(read({ ACCOUNT_STORAGE_MB: "5" })).toThrow("ACCOUNT_STORAGE_MB")
  expect(read({ AGENTBAG_EDITION: "home" })).toThrow(
    "AGENTBAG_EDITION is neither cloud nor selfhosted"
  )
})

test("billing settings are passed over, whatever they hold", () => {
  const whop = { WHOP_API_KEY: "key", WHOP_SANDBOX: "maybe" }
  expect(readSettings({ ...complete, ...whop }).whop).toBeNull()
})

test("what it reads from others is on, and each part can be off", () => {
  const { mcpRegistryUrl, mcpPictures, skillsFromGitHub } =
    readSettings(complete)
  expect(mcpRegistryUrl).toBe("https://registry.modelcontextprotocol.io")
  expect(mcpPictures).toBe(true)
  expect(skillsFromGitHub).toBe(true)
  const off = {
    MCP_REGISTRY_URL: "",
    MCP_PICTURES: "off",
    SKILLS_FROM_GITHUB: "off",
  }
  expect(readSettings({ ...complete, ...off })).toMatchObject({
    mcpRegistryUrl: null,
    mcpPictures: false,
    skillsFromGitHub: false,
  })
})

test("sign-up needs mail, and no Turnstile", () => {
  const why = (environment: object) =>
    whySignUpIsClosed(readSettings({ ...complete, ...environment }), false)
  expect(why({})).toContain("account command")
  expect(why(mail)).toBeNull()
})

test("the address of a visitor is the one the proxy saw", () => {
  const of = (headers: Record<string, string>) =>
    clientAddress(new Headers(headers))
  expect(of({ "x-forwarded-for": "203.0.113.7" })).toBe("203.0.113.7")
  // The first of several is whatever the visitor sent.
  expect(of({ "x-forwarded-for": "1.2.3.4, 203.0.113.7" })).toBeNull()
  expect(of({ "cf-connecting-ip": "203.0.113.7" })).toBeNull()
})
