import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { DEFAULT_LIMITS } from "@agentbag/contract"
import { eq } from "drizzle-orm"
import { afterAll, expect, test } from "vitest"
import { client, db } from "../db"
import { pack, packBlob, packRelease } from "../db/schema"
import { sha256 } from "../testing"
import { checkPack, PACKS_FOLDER, PackError, readPack } from "./source"
import { folderOf, newSlug, release, skill } from "./testing"

afterAll(() => client.end())

const SKILL = "skills/review/SKILL.md"

/** What the check says about a pack with these files. */
function problemsOf(files: Record<string, string>) {
  const slug = "test-pack"
  try {
    checkPack(slug, folderOf({ slug, files }))
    return []
  } catch (error) {
    if (error instanceof PackError) return error.problems
    throw error
  }
}

function releasesOf(slug: string) {
  return db
    .select({
      version: packRelease.version,
      manifest: packRelease.manifest,
      changelog: packRelease.changelog,
    })
    .from(packRelease)
    .innerJoin(pack, eq(pack.id, packRelease.packId))
    .where(eq(pack.slug, slug))
    .orderBy(packRelease.id)
}

test("a pack may hold every kind of file that a pack brings", () => {
  expect(
    problemsOf({
      [SKILL]: skill("review"),
      "skills/review/notes/more.md": "More.",
      "instructions/packs/test-pack.md": "Be careful.",
      "mcp/docs.json": JSON.stringify({
        name: "docs",
        transport: "http",
        url: "https://docs.example.com/mcp",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: a placeholder
        headers: { Authorization: "Bearer ${DOCS_TOKEN}" },
      }),
      "hooks/format.json": JSON.stringify({
        name: "format",
        event: "post-tool-use",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: a placeholder
        command: "${BAG_HOOKS}/format.sh",
      }),
      "hooks/scripts/format.sh": "#!/bin/sh\n",
    })
  ).toEqual([])
})

const key = `ghp_${randomBytes(18).toString("hex")}`
const thirteen = Object.fromEntries(
  Array.from({ length: 13 }, (_, n) => [
    `skills/s-${n}/SKILL.md`,
    skill(`s-${n}`),
  ])
)

test.each<[string, Record<string, string>, RegExp]>([
  ["an unsafe path", { "skills/review/../../x": "" }, /not a safe path/],
  ["an unknown place", { "notes.md": "" }, /does not belong in a pack/],
  ["personal files", { "instructions/shared.md": "" }, /does not belong/],
  [
    "the instructions of another pack",
    { "instructions/packs/x.md": "" },
    /does not belong/,
  ],
  ["a file that is never synced", { "skills/review/.env": "" }, /never synced/],
  ["a collision", { "skills/review/skill.md": "" }, /same disk/],
  ["13 skills", thirteen, /at most 12 skills/],
  [
    "a skill without SKILL.md",
    { "skills/other/notes.md": "" },
    /has no SKILL.md/,
  ],
  ["no front matter", { [SKILL]: "Review." }, /no front matter/],
  ["another name", { [SKILL]: skill("other") }, /name.*must be "review"/],
  ["no description", { [SKILL]: "---\nname: review\n---\n" }, /description/],
  [
    "a long description",
    { [SKILL]: `---\nname: review\ndescription: ${"a".repeat(1024)}\n---\n` },
    /under 1024/,
  ],
  [
    "a description that YAML reads differently",
    { [SKILL]: "---\nname: review\ndescription: Use it: now\n---\n" },
    /quotes/,
  ],
  [
    "a secret",
    { "skills/review/notes.md": `one\ntoken ${key}` },
    /secret.*line 2/,
  ],
  [
    "a secret in an MCP server",
    {
      "mcp/docs.json": JSON.stringify({
        name: "docs",
        transport: "stdio",
        command: "docs",
        env: { DOCS_PASSWORD: "hunter2" },
      }),
    },
    /placeholder/,
  ],
  ["a wrong MCP file", { "mcp/docs.json": '{"name":"docs"}' }, /transport/],
  [
    "a hook for an unknown event",
    { "hooks/a.json": '{"name":"a","event":"never","command":"x"}' },
    /event/,
  ],
  [
    "a hook whose script is missing",
    {
      "hooks/a.json":
        '{"name":"a","event":"stop","command":"agentbag run-hook a.mjs"}',
    },
    /runs a\.mjs, which is not in the pack/,
  ],
  [
    "a script of the tool for another event",
    {
      "hooks/a.json":
        '{"name":"a","event":"pre-tool-use","command":"agentbag run-hook a.mjs"}',
      "hooks/scripts/a.mjs": "",
    },
    /event stop/,
  ],
  ["what is not JSON", { "hooks/a.json": "{" }, /not JSON/],
  [
    "an oversized file",
    {
      "skills/review/big.txt": "a ".repeat(DEFAULT_LIMITS.maxFileBytes / 2 + 1),
    },
    /at most 524288 bytes/,
  ],
  [
    "too much in all",
    Object.fromEntries(
      Array.from({ length: 5 }, (_, n) => [
        `skills/review/${n}.txt`,
        "a ".repeat(DEFAULT_LIMITS.maxFileBytes / 2),
      ])
    ),
    /pack holds at most/,
  ],
])("%s is refused", (_, files, problem) => {
  const problems = problemsOf({ [SKILL]: skill("review"), ...files })
  expect(problems.join("\n")).toMatch(problem)
  expect(problems.join("\n")).not.toContain(key)
})

test("a wrong pack.json is refused", () => {
  const slug = newSlug()
  const files = { [SKILL]: skill("review") }
  const check = (name: string, about: string | null) => () => {
    const folder = folderOf({ slug, files })
    if (about === null) folder.delete("pack.json")
    else folder.set("pack.json", Buffer.from(about))
    return checkPack(name, folder)
  }
  const good = JSON.parse(String(folderOf({ slug, files }).get("pack.json")))
  const withField = (field: object) => JSON.stringify({ ...good, ...field })

  expect(check(slug, withField({}))().version).toBe("1.0.0")
  expect(check(slug, null)).toThrow(/pack.json is missing/)
  expect(check("other", withField({}))).toThrow(/slug/)
  expect(check(slug, withField({ version: "1.0" }))).toThrow(/version/)
  expect(check(slug, withField({ version: "1.0.1" }))).toThrow(/changelog/)
  expect(check(slug, withField({ tier: "gold" }))).toThrow(/tier/)
})

test("a release is written once and never changed", async () => {
  const slug = newSlug()
  const files = {
    [SKILL]: skill("review", slug),
    "hooks/scripts/run.sh": "#!/bin/sh\necho hi\n",
  }
  expect(await release({ slug, files })).toBe(true)
  expect(await release({ slug, files })).toBe(false)

  const changed = { ...files, [SKILL]: skill("review", "Other.") }
  for (const other of [
    { slug, files: changed },
    { slug, files, changelog: "Another text" },
  ]) {
    await expect(release(other)).rejects.toThrow(/1\.0\.0 is published/)
  }

  const releases = await releasesOf(slug)
  expect(releases).toEqual([
    {
      version: "1.0.0",
      changelog: "What is new in 1.0.0",
      manifest: {
        [SKILL]: {
          sha256: sha256(files[SKILL]),
          size: Buffer.byteLength(files[SKILL]),
        },
        "hooks/scripts/run.sh": expect.objectContaining({ exec: true }),
      },
    },
  ])
  const [stored] = await db
    .select({ bytes: packBlob.bytes })
    .from(packBlob)
    .where(eq(packBlob.sha256, sha256(files[SKILL])))
  expect(Buffer.from(stored?.bytes ?? []).toString()).toBe(files[SKILL])
})

test("the command publishes every folder and passes over a plain file", async () => {
  const root = mkdtempSync(join(tmpdir(), "packs-"))
  try {
    const slug = newSlug()
    for (const [path, bytes] of folderOf({
      slug,
      files: { [SKILL]: skill("review") },
    })) {
      const file = join(root, slug, path)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, bytes)
    }
    writeFileSync(join(root, "results.json"), "{}")
    const said = execFileSync(
      process.execPath,
      [join(import.meta.dirname, "publish.ts"), "--from", root],
      { encoding: "utf8" }
    )
    expect(said).toBe(`${slug} 1.0.0 published\n`)
    expect(await releasesOf(slug)).toHaveLength(1)
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10 })
  }
  // Starts a second Node.js, which takes seconds on a busy computer.
}, 30_000)

test("a new release has a higher version", async () => {
  const slug = newSlug()
  const files = { [SKILL]: skill("review") }
  await release({ slug, version: "1.9.0", files })
  for (const version of ["1.8.9", "1.2.10", "0.10.0"]) {
    await expect(release({ slug, version, files })).rejects.toThrow(/higher/)
  }
  expect(await release({ slug, version: "1.10.0", files })).toBe(true)
  // An older checkout is deployed again: its release is there already.
  expect(await release({ slug, version: "1.9.0", files })).toBe(false)
  expect((await releasesOf(slug)).map(({ version }) => version)).toEqual([
    "1.9.0",
    "1.10.0",
  ])
})

test("a free pack never becomes a paid one", async () => {
  const slug = newSlug()
  const files = { [SKILL]: skill("review") }
  await release({ slug, files })
  await expect(
    release({ slug, version: "2.0.0", tier: "paid", files })
  ).rejects.toThrow(/stays free/)
})

test("one release published twice at once is written once", async () => {
  const slug = newSlug()
  const files = { [SKILL]: skill("review") }
  const answers = await Promise.all([
    release({ slug, files }),
    release({ slug, files }),
  ])
  expect(answers.sort()).toEqual([false, true])
  expect(await releasesOf(slug)).toHaveLength(1)
})

test("the pack that was free first is still there", async () => {
  const source = await readPack(join(PACKS_FOLDER, "git-and-quality"))
  expect(source).toMatchObject({ slug: "git-and-quality", tier: "free" })
  const skills = [...source.files.keys()].filter((p) => p.endsWith("/SKILL.md"))
  expect(skills).toHaveLength(4)
})
