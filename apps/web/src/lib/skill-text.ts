import {
  frontMatter,
  MAX_DESCRIPTION,
  skillDescription,
  skillName,
} from "./front-matter"

/*
 * The `SKILL.md` that a person writes. The Agent Skills format asks for a
 * `name`, which is the name of the skill's folder, and a `description`.
 */

/** What a new `SKILL.md` starts as. */
export const newSkill = (name: string) => `---
name: ${name}
description:
---

`

/** The same text with another `name` in its front matter. */
export function withSkillName(text: string, name: string) {
  const matter = frontMatter(text)
  if (!matter) return text
  const renamed = matter.replace(/^name:.*$/m, () => `name: ${name}`)
  return text.replace(matter, () => renamed)
}

/**
 * Why agents would not take this as the `SKILL.md` of a skill, or `null`. A name
 * of `null` is not compared: a skill from a machine may have another one.
 */
export function skillProblem(text: string, name: string | null) {
  if (frontMatter(text) === null) {
    return "Start the text with three dashes, a name, a description and three dashes. Agents find a skill by these lines."
  }
  if (name !== null && skillName(text) !== name) {
    return `The name in the text must be ${name}, like the skill.`
  }
  const description = skillDescription(text)
  if (!description) {
    return "Fill in the description in the text. It tells an agent when to use the skill."
  }
  return description.length > MAX_DESCRIPTION
    ? `The description holds at most ${MAX_DESCRIPTION.toLocaleString("en")} characters.`
    : null
}
