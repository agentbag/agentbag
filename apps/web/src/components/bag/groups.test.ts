import { expect, test } from "vitest"
import type { Group, Item } from "@/server/services/bagContents"
import { shownGroups } from "./groups"

const group = (kind: Group["kind"], titles: string[], total = titles.length) =>
  ({
    kind,
    total,
    items: titles.map(
      (title) =>
        ({
          id: `${kind}/${title}`,
          title,
          files: [{ path: `${kind}/${title}/notes-of-${title}.md` }],
        }) as Item
    ),
  }) as Group

const SKILLS = Array.from({ length: 200 }, (_, at) => `skill ${at}`)
const GROUPS = [
  group("skills", SKILLS, 300),
  group("memory", ["MEMORY.md", "Build notes"]),
]
const shown = (section?: Group["kind"], text = "") =>
  shownGroups(GROUPS, { section, text }).map(
    ({ kind, total, shown }) => [kind, shown.length, total] as const
  )

test("all parts show their start, and a chosen one is whole", () => {
  expect(shown()).toEqual([
    ["skills", 10, 300],
    ["memory", 2, 2],
  ])
  expect(shown("skills")).toEqual([["skills", 200, 300]])
  expect(shown("hooks")).toEqual([])
})

test("words narrow by name, also beyond the start of a part", () => {
  expect(shown(undefined, "199")).toEqual([["skills", 1, 300]])
  expect(shown("memory", "  memory ")).toEqual([["memory", 1, 2]])
  expect(shown("memory", "NOTES build")).toEqual([["memory", 1, 2]])
  expect(shown("memory", "skill")).toEqual([])
  // A memory is found by its notes, a skill not by its files.
  expect(shown(undefined, "notes-of")).toEqual([["memory", 2, 2]])
  // Spaces alone are no words.
  expect(shown(undefined, "  ")).toEqual(shown())
})
