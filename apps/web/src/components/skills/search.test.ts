import { expect, test } from "vitest"
import type { CatalogueEntry } from "@/server/services/skills"
import { findSkills } from "./search"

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
  scripts: 0,
  files: 1,
  state: "new",
  ...more,
})
const ALL = [
  entry("pdf", "Read and fill forms."),
  entry("review", "Look at a change before it is merged."),
  entry("vue", "Components.", { repository: "bob/vue", author: "Bob" }),
  entry("ship", "Release a change.", { state: "update" }),
]
const find = (text: string, source: string | null = null) =>
  findSkills(ALL, text, source).map(({ name }) => name)

test("finds by every word, in the name, the description or the author", () => {
  expect(find("Change")).toEqual(["ship", "review"])
  expect(find(" merged  LOOK ")).toEqual(["review"])
  expect(find("bob")).toEqual(["vue"])
  expect(find("nothing")).toEqual([])
})

test("an update comes first, and a source leaves out the others", () => {
  expect(find("")).toEqual(["ship", "pdf", "review", "vue"])
  expect(find("", "bob/vue")).toEqual(["vue"])
})
