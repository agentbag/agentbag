import { SKILL_CATEGORIES, type SkillCategory } from "@/lib/skill-categories"
import type { CatalogueEntry } from "@/server/services/skills"

export type SkillFilter = {
  /** All of its words have to be in a skill. */
  text: string
  /** `null` for every one. */
  source: string | null
  category: SkillCategory | null
}
export const NO_FILTER: SkillFilter = { text: "", source: null, category: null }

/** The skills that the filter lets through, updates first. */
export function findSkills(
  skills: CatalogueEntry[],
  { text, source, category }: SkillFilter
) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  const found = skills.filter((skill) => {
    if (source !== null && skill.repository !== source) return false
    if (category !== null && skill.category !== category) return false
    const { name, description, author } = skill
    const all = `${name} ${description} ${author}`.toLowerCase()
    return words.every((word) => all.includes(word))
  })
  const isUpdate = ({ state }: CatalogueEntry) => Number(state === "update")
  return found.sort((a, b) => isUpdate(b) - isUpdate(a))
}

/** What the menus offer: what the catalogue has, each with a skill in it. */
export function optionsOf(skills: CatalogueEntry[]) {
  const sources = new Set(skills.map(({ repository }) => repository))
  const categories = new Set(skills.map(({ category }) => category))
  const known = Object.keys(SKILL_CATEGORIES) as SkillCategory[]
  return {
    sources: [...sources]
      .sort((a, b) => a.localeCompare(b, "en"))
      .map((value) => ({ value, label: value })),
    categories: known
      .filter((value) => categories.has(value))
      .map((value) => ({ value, label: SKILL_CATEGORIES[value] })),
  }
}
