import { expect, test } from "vitest"
import type { CatalogueEntry } from "@/server/services/skills"
import { findSkills, NO_FILTER, optionsOf, type SkillFilter } from "./search"

const entry = (
  name: string,
  description: string,
  more: Partial<CatalogueEntry> = {}
): CatalogueEntry => ({
  id: name,
  name,
  description,
  author: "Ada",
  repository: "ada/kit",
  path: `skills/${name}`,
  commit: "0".repeat(40),
  licence: "MIT",
  category: "other",
  scripts: 0,
  files: 1,
  state: "new",
  ...more,
})
const ALL = [
  entry("pdf", "Read and fill forms.", { category: "documents" }),
  entry("review", "Look at a change before it is merged.", {
    category: "reviews",
  }),
  entry("vue", "Components.", { repository: "bob/vue", author: "Bob" }),
  entry("ship", "Release a change.", { state: "update", category: "reviews" }),
]
const find = (text: string, more: Partial<SkillFilter> = {}) =>
  findSkills(ALL, { ...NO_FILTER, text, ...more }).map(({ name }) => name)

test("finds by every word, in the name, the description or the author", () => {
  expect(find("Change")).toEqual(["ship", "review"])
  expect(find(" merged  LOOK ")).toEqual(["review"])
  expect(find("bob")).toEqual(["vue"])
  expect(find("nothing")).toEqual([])
})

test("an update comes first, and a source leaves out the others", () => {
  expect(find("")).toEqual(["ship", "pdf", "review", "vue"])
  expect(find("", { source: "bob/vue" })).toEqual(["vue"])
})

test("a category goes together with the words and the source", () => {
  expect(find("", { category: "reviews" })).toEqual(["ship", "review"])
  expect(find("merged", { category: "reviews" })).toEqual(["review"])
  expect(find("", { category: "reviews", source: "bob/vue" })).toEqual([])
})

test("the menus offer what is there, the categories in their own order", () => {
  const { sources, categories } = optionsOf(ALL)
  expect(sources.map(({ value }) => value)).toEqual(["ada/kit", "bob/vue"])
  expect(categories).toEqual([
    { value: "reviews", label: "Git and reviews" },
    { value: "documents", label: "Writing and documents" },
    { value: "other", label: "Other" },
  ])
})
