/**
 * What the skills of the catalogue are about, in the order of the menu. Each
 * skill has one, which the list of sources gives it by hand.
 */
export const SKILL_CATEGORIES = {
  planning: "Planning and research",
  testing: "Testing",
  debugging: "Debugging and performance",
  reviews: "Git and reviews",
  security: "Security",
  design: "Design",
  frontend: "Frontend",
  mobile: "Mobile apps",
  backend: "Backend and services",
  databases: "Databases",
  infrastructure: "Infrastructure",
  languages: "Languages and tools",
  agents: "AI and agents",
  documents: "Writing and documents",
  other: "Other",
} as const
export type SkillCategory = keyof typeof SKILL_CATEGORIES
