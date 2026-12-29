import { randomUUID } from "node:crypto"
import { afterEach, expect, test, vi } from "vitest"
import { skill } from "../packs/testing"
import { collect } from "./collect"
import { licenceOf } from "./licence"
import type { SkillSource } from "./sources"
import { SOURCES, skillsOf } from "./sources"
import { archiveOf, COMMIT, MIT, OTHER_COMMIT, type TestEntry } from "./testing"

const fetched = vi.spyOn(globalThis, "fetch")
afterEach(() => void fetched.mockReset())

const source = (skills: string[], more: Partial<SkillSource> = {}) => ({
  repository: `ada/${randomUUID()}`,
  author: "Ada",
  commit: COMMIT,
  licence: "MIT" as const,
  folder: "skills",
  skills: { other: skills },
  ...more,
})

const answer = async (entries: TestEntry[], commit = COMMIT) =>
  fetched.mockResolvedValue(new Response(await archiveOf(entries, commit)))

test("a source gives its good skills, each with the licence", async () => {
  await answer([
    { name: "LICENSE", text: MIT },
    { name: "NOTICE.md", text: "Thanks to Bob." },
    { name: "skills/tidy/SKILL.md", text: skill("tidy") },
    { name: "skills/ship/SKILL.md", text: skill("ship") },
    { name: "skills/ship/LICENSE.txt", text: MIT },
    { name: "skills/other/SKILL.md", text: skill("other") },
  ])
  const { skills, refused } = await collect(source(["tidy", "ship"]))
  expect(refused).toEqual([])
  expect(skills.map(({ manifest }) => Object.keys(manifest).sort())).toEqual([
    ["skills/tidy/LICENSE", "skills/tidy/NOTICE.md", "skills/tidy/SKILL.md"],
    [
      "skills/ship/LICENSE.txt",
      "skills/ship/NOTICE.md",
      "skills/ship/SKILL.md",
    ],
  ])
  expect(skills[0]).toMatchObject({
    name: "tidy",
    author: "Ada",
    commit: COMMIT,
    licence: "MIT",
    path: "skills/tidy",
  })
})

test("each skill has the category that the list gives it", async () => {
  await answer([
    { name: "LICENSE", text: MIT },
    { name: "tidy/SKILL.md", text: skill("tidy") },
    { name: "deep/ship/SKILL.md", text: skill("ship") },
    { name: "other/SKILL.md", text: skill("other") },
  ])
  // Here the skills are at the top of the repository, without a folder.
  const from = { ...source([]), folder: "" }
  const { skills, refused } = await collect({
    ...from,
    skills: { reviews: ["tidy"], testing: ["deep/ship"] },
  })
  expect(refused).toEqual([])
  expect(
    skills.map(({ name, path, category }) => [name, path, category])
  ).toEqual([
    ["tidy", "tidy", "reviews"],
    ["ship", "deep/ship", "testing"],
  ])
})

test("a file that is only named like a licence does not stand for one", async () => {
  await answer([
    { name: "LICENSE", text: MIT },
    { name: "NOTICE", text: "Thanks to Bob." },
    { name: "skills/tidy/SKILL.md", text: skill("tidy") },
    { name: "skills/tidy/license-check.md", text: "How to check." },
    { name: "skills/ship/SKILL.md", text: skill("ship") },
    { name: "skills/ship/LICENSE-MIT.txt", text: MIT },
  ])
  const { skills, refused } = await collect(source(["tidy", "ship"]))
  expect(refused).toEqual([])
  expect(skills.map(({ manifest }) => Object.keys(manifest).sort())).toEqual([
    [
      "skills/tidy/LICENSE",
      "skills/tidy/NOTICE",
      "skills/tidy/SKILL.md",
      "skills/tidy/license-check.md",
    ],
    [
      "skills/ship/LICENSE-MIT.txt",
      "skills/ship/NOTICE",
      "skills/ship/SKILL.md",
    ],
  ])
})

test("a skill that fails is left out and named", async () => {
  await answer([
    { name: "LICENSE", text: MIT },
    { name: "skills/good/SKILL.md", text: skill("good") },
    { name: "skills/linked/SKILL.md", text: skill("linked") },
    { name: "skills/linked/x", type: "symlink", link: "../../../etc/passwd" },
    { name: "skills/bound/SKILL.md", text: skill("bound") },
    { name: "skills/bound/LICENSE", text: `${MIT}\nNot for sale.` },
  ])
  const from = source(["good", "linked", "bound", "missing"])
  const { skills, refused } = await collect(from)
  expect(skills.map(({ name }) => name)).toEqual(["good"])
  expect(refused.map(({ path, problems }) => [path, ...problems])).toEqual([
    ["skills/linked", "x: is a link"],
    ["skills/bound", "the licence is not a known one, not MIT"],
    ["skills/missing", "SKILL.md is missing"],
  ])
})

test("an archive of another commit than the pinned one is refused", async () => {
  await answer([{ name: "LICENSE", text: MIT }], OTHER_COMMIT)
  await expect(collect(source(["tidy"]))).rejects.toThrow("is not at")
})

test("the list in the repository is well formed", () => {
  expect(licenceOf(MIT)).toBe("MIT")
  const paths = SOURCES.flatMap((source) =>
    skillsOf(source).map(({ path }) => `${source.repository}/${path}`)
  )
  expect(new Set(paths).size).toBe(paths.length)
  const repositories = SOURCES.map(({ repository }) => repository)
  expect(new Set(repositories).size).toBe(repositories.length)
  for (const source of SOURCES) {
    const { commit, repository, skills } = source
    // A list by hand forgets, so nothing in it may be left without a kind.
    expect(skills).not.toHaveProperty("other")
    expect(skillsOf(source).length).toBeGreaterThan(0)
    expect(commit).toMatch(/^[0-9a-f]{40}$/)
    expect(repository).toMatch(/^[\w-]+\/[\w.-]+$/)
  }
})
