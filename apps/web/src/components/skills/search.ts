import type { CatalogueEntry } from "@/server/services/skills"

/** Those from `source` that hold every word of `text`, updates first. */
export function findSkills(
  skills: CatalogueEntry[],
  text: string,
  source: string | null
) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  const found = skills.filter(({ name, description, author, repository }) => {
    if (source !== null && repository !== source) return false
    const all = `${name} ${description} ${author}`.toLowerCase()
    return words.every((word) => all.includes(word))
  })
  const isUpdate = ({ state }: CatalogueEntry) => Number(state === "update")
  return found.sort((a, b) => isUpdate(b) - isUpdate(a))
}
