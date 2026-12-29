import { generateKeyPairSync } from "node:crypto"
import { afterEach, expect, test, vi } from "vitest"
import { checkSignature } from "../bot-testing"
import { settings } from "../settings"
import type { RepositoryFolder } from "./address"
import { GitHubError, readRepository } from "./github"
import { archiveOf, COMMIT, streamOf } from "./testing"

const FOLDER: RepositoryFolder = {
  owner: "ada",
  repo: "tools",
  ref: "main",
  path: "",
}
const SKILL = { name: "skills/tidy/SKILL.md", text: "Tidy." }

const fetched = vi.spyOn(globalThis, "fetch")
afterEach(() => void fetched.mockReset())

const answer = (status: number, body?: ReadableStream | null, headers = {}) =>
  fetched.mockResolvedValue(new Response(body, { status, headers }))

const reasonOf = async (reading: Promise<unknown>) => {
  try {
    await reading
  } catch (error) {
    if (error instanceof GitHubError) return error.reason
    throw error
  }
  return null
}

test("only GitHub's archive host is asked, once, with nothing about anybody", async () => {
  answer(200, await archiveOf([SKILL]))
  const { commit, entries } = await readRepository(FOLDER, () => true)
  expect(commit).toBe(COMMIT)
  expect(entries.map(({ path }) => path)).toEqual([SKILL.name])

  expect(fetched).toHaveBeenCalledTimes(1)
  const [url, options] = fetched.mock.calls[0] ?? []
  expect(url).toBe("https://codeload.github.com/ada/tools/tar.gz/main")
  expect(options?.redirect).toBe("manual")
  expect(options?.signal).toBeInstanceOf(AbortSignal)
  expect([...new Headers(options?.headers).keys()]).toEqual(["user-agent"])
})

test("with a signing key the request is signed", async () => {
  const { privateKey } = generateKeyPairSync("ed25519")
  const der = privateKey.export({ format: "der", type: "pkcs8" })
  vi.stubEnv("BOT_SIGNING_KEY", der.toString("base64"))
  settings.botSigningKey = privateKey
  try {
    answer(200, await archiveOf([SKILL]))
    await readRepository(FOLDER, () => true)
    const [url, options] = fetched.mock.calls[0] ?? []
    const headers = Object.fromEntries(new Headers(options?.headers))
    const { signatureAgent } = await checkSignature({
      url: String(url),
      headers,
    })
    expect(signatureAgent?.uri).toBe(settings.origin)
  } finally {
    vi.unstubAllEnvs()
    settings.botSigningKey = null
  }
})

test("a signing key that cannot be read does not stop the request", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  vi.stubEnv("BOT_SIGNING_KEY", "broken")
  answer(200, await archiveOf([SKILL]))
  const { commit } = await readRepository(FOLDER, () => true)
  vi.unstubAllEnvs()
  expect(commit).toBe(COMMIT)
  const headers = new Headers(fetched.mock.calls[0]?.[1]?.headers)
  expect([...headers.keys()]).toEqual(["user-agent"])
  expect(log).toHaveBeenCalledTimes(1)
  log.mockRestore()
})

test("without a ref it is the main branch", async () => {
  answer(200, await archiveOf([SKILL]))
  await readRepository({ ...FOLDER, ref: null }, () => true)
  expect(fetched.mock.calls[0]?.[0]).toBe(
    "https://codeload.github.com/ada/tools/tar.gz/HEAD"
  )
})

test("a redirect is not followed, wherever it leads", async () => {
  answer(302, null, { location: "http://169.254.169.254/latest/meta-data" })
  expect(await reasonOf(readRepository(FOLDER, () => true))).toBe("unavailable")
  expect(fetched).toHaveBeenCalledTimes(1)
})

test.each([
  { owner: "ada/../..", repo: "tools", ref: "main" },
  { owner: "ada", repo: "..", ref: "main" },
  { owner: "ada", repo: "tools", ref: "../../x" },
  { owner: "ada", repo: "tools", ref: "main?x=1" },
  { owner: "evil.test#", repo: "tools", ref: "main" },
])("parts that were not checked are never sent: %j", async (parts) => {
  const reading = readRepository({ ...FOLDER, ...parts }, () => true)
  expect(await reasonOf(reading)).toBe("not_found")
  expect(fetched).not.toHaveBeenCalled()
})

test("what goes wrong has a name", async () => {
  answer(404)
  expect(await reasonOf(readRepository(FOLDER, () => true))).toBe("not_found")
  answer(503)
  expect(await reasonOf(readRepository(FOLDER, () => true))).toBe("unavailable")
  answer(200, streamOf(new TextEncoder().encode("<html>")))
  expect(await reasonOf(readRepository(FOLDER, () => true))).toBe("unavailable")
  fetched.mockRejectedValue(new TypeError("fetch failed"))
  expect(await reasonOf(readRepository(FOLDER, () => true))).toBe("unavailable")
  fetched.mockRejectedValue(new DOMException("Too slow", "TimeoutError"))
  expect(await reasonOf(readRepository(FOLDER, () => true))).toBe("too_slow")
})

test("a repository that is too large is stopped on the way", async () => {
  let sent = 0
  const endless = new ReadableStream({
    pull(controller) {
      sent += 1
      controller.enqueue(new Uint8Array(1024 * 1024))
    },
  })
  answer(200, endless)
  const reading = readRepository(FOLDER, () => true, { maxArchiveBytes: 3e6 })
  // What is no archive at all may be noticed before the size is.
  expect(["too_large", "unavailable"]).toContain(await reasonOf(reading))
  expect(sent).toBeLessThan(20)
})

test("an archive that does not name its commit is refused", async () => {
  answer(200, await archiveOf([SKILL], "not a commit"))
  expect(await reasonOf(readRepository(FOLDER, () => true))).toBe("unavailable")
})

test("nobody is asked where the owner of the server switched it off", async () => {
  // Also with a word that is not one of the setting's.
  for (const word of ["off", "false"]) {
    vi.stubEnv("SKILLS_FROM_GITHUB", word)
    expect(await reasonOf(readRepository(FOLDER, () => true))).toBe(
      "switched_off"
    )
  }
  vi.unstubAllEnvs()
  expect(fetched).not.toHaveBeenCalled()
})
