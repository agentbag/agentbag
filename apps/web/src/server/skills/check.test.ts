import { DEFAULT_LIMITS } from "@agentbag/contract"
import { expect, test } from "vitest"
import type { ArchiveEntry } from "./archive"
import { checkSkill, MAX_SKILL_BYTES, MAX_SKILL_FILES } from "./check"

const SKILL =
  "---\nname: tidy\ndescription: Use when a room is a mess.\n---\n\nTidy.\n"

const file = (path: string, content: string | Uint8Array): ArchiveEntry => ({
  path,
  kind: "file",
  bytes: Buffer.from(content),
})

const problemsOf = (...entries: ArchiveEntry[]) => {
  const checked = checkSkill([file("SKILL.md", SKILL), ...entries])
  return "problems" in checked ? checked.problems : []
}

const skillWith = (text: string) => {
  const checked = checkSkill([file("SKILL.md", text)])
  return "problems" in checked ? checked.problems : checked.skill
}

test("a good skill becomes the files of a bag, and its scripts are named", () => {
  const checked = checkSkill([
    file("SKILL.md", SKILL),
    file("notes/more.md", "More."),
    file("scripts/run.py", "print(1)\n"),
    file("bin/go", "#!/bin/sh\necho go\n"),
  ])
  if ("problems" in checked) throw new Error(checked.problems.join())
  const { skill } = checked
  expect(skill).toMatchObject({
    name: "tidy",
    description: "Use when a room is a mess.",
    scripts: ["bin/go", "scripts/run.py"],
  })
  expect(Object.keys(skill.manifest).sort()).toEqual([
    "skills/tidy/SKILL.md",
    "skills/tidy/bin/go",
    "skills/tidy/notes/more.md",
    "skills/tidy/scripts/run.py",
  ])
  expect(skill.manifest["skills/tidy/bin/go"]).toMatchObject({ exec: true })
  expect(skill.manifest["skills/tidy/SKILL.md"]).not.toHaveProperty("exec")
})

test.each([
  ["../outside.md", "is not a safe path"],
  ["/etc/passwd", "is not a safe path"],
  ["notes\\more.md", "is not a safe path"],
  ["aux.md", "is not a safe path"],
  ["notes/GIT~1", "is not a safe path"],
  [".env.local", "is never synced"],
  ["node_modules/x/index.js", "is never synced"],
])("a skill with the file %s is refused", (path, problem) => {
  expect(problemsOf(file(path, "x"))).toEqual([`${path}: ${problem}`])
})

test("a link, a large file and data that is no text are refused", () => {
  expect(problemsOf({ path: "link", kind: "link" })).toEqual([
    "link: is a link",
  ])
  expect(problemsOf({ path: "big", kind: "too-large" })).toEqual([
    `big: holds more than ${DEFAULT_LIMITS.maxFileBytes} bytes`,
  ])
  const large = "x".repeat(DEFAULT_LIMITS.maxFileBytes + 1)
  expect(problemsOf(file("big", large))).toEqual([
    `big: holds more than ${DEFAULT_LIMITS.maxFileBytes} bytes`,
  ])
  expect(problemsOf(file("logo.png", new Uint8Array([0x89, 0, 1])))).toEqual([
    "logo.png: is not text",
  ])
})

test("text that a reader would not see is refused", () => {
  const tag = String.fromCodePoint(0xe0041)
  expect(problemsOf(file("a.md", `Hello${tag}`))).toEqual([
    "a.md: holds hidden characters (line 1)",
  ])
  expect(problemsOf(file("b.md", "one\ntwo \u202e three"))).toEqual([
    "b.md: holds hidden characters (line 2)",
  ])
})

test("a secret is refused, and never repeated", () => {
  const secret = `ghp_${"a1B2c3D4e5F6".repeat(3)}`
  const problems = problemsOf(file("notes.md", `Token: ${secret}`))
  expect(problems).toHaveLength(1)
  expect(problems[0]).toMatch(/^notes\.md: looks like it holds a secret/)
  expect(problems.join()).not.toContain(secret)
})

test("a skill that is too much, or whose paths collide, is refused", () => {
  const many = Array.from({ length: MAX_SKILL_FILES }, (_, n) =>
    file(`${n}.md`, "x")
  )
  expect(problemsOf(...many)).toEqual([
    `The skill holds more than ${MAX_SKILL_FILES} files`,
  ])
  const half = "x".repeat(DEFAULT_LIMITS.maxFileBytes)
  const parts = Math.ceil(MAX_SKILL_BYTES / DEFAULT_LIMITS.maxFileBytes)
  expect(
    problemsOf(
      ...Array.from({ length: parts }, (_, n) => file(`${n}.txt`, half))
    )
  ).toEqual([`The skill holds more than ${MAX_SKILL_BYTES} bytes`])
  expect(problemsOf(file("A.md", "x"), file("a.md", "y"))).toEqual([
    "A.md, a.md: cannot be written to the same disk",
  ])
})

test("a skill without a usable SKILL.md is refused", () => {
  expect(checkSkill([file("README.md", "x")])).toEqual({
    problems: ["SKILL.md is missing"],
  })
  expect(skillWith("# Tidy\n")).toEqual(["SKILL.md: has no front matter"])
  expect(skillWith("---\ndescription: x\n---\n")).toEqual([
    "SKILL.md: has no name that a folder can have",
  ])
  expect(skillWith("---\nname: ../up\ndescription: x\n---\n")).toEqual([
    "SKILL.md: has no name that a folder can have",
  ])
  expect(skillWith("---\nname: tidy\n---\n")).toEqual([
    "SKILL.md: has no description",
  ])
  expect(
    skillWith(`---\nname: tidy\ndescription: ${"x".repeat(1_025)}\n---\n`)
  ).toEqual(["SKILL.md: description is over 1024 characters"])
})
