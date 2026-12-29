import { queryOptions } from "@tanstack/react-query"
import {
  catalogueFile,
  catalogueSkill,
  packSkill,
  packSkillFile,
  skillScreen,
  skillUpdate,
} from "@/server/functions/skills"
import { BAG_KEY } from "./bag-queries"

// A failure is shown at once, with a button to try again.
const shared = { retry: false } as const

// Under the key of the bags: a change to a bag changes what these show.
export const skillScreenQuery = (slug: string | undefined) =>
  queryOptions({
    ...shared,
    queryKey: [...BAG_KEY, "skills", slug ?? null],
    queryFn: () => skillScreen({ data: { slug } }),
  })

export const skillUpdateQuery = (bagId: string, name: string) =>
  queryOptions({
    ...shared,
    queryKey: [...BAG_KEY, "skill-update", bagId, name],
    queryFn: () => skillUpdate({ data: { bagId, name } }),
  })

// The commit and the hash are in the keys, so what changed is read again.
export const catalogueSkillQuery = (id: string, commit: string) =>
  queryOptions({
    ...shared,
    queryKey: ["catalogue-skill", id, commit],
    queryFn: () => catalogueSkill({ data: { id } }),
  })

export const catalogueFileQuery = (id: string, name: string, sha256: string) =>
  queryOptions({
    ...shared,
    queryKey: ["catalogue-file", id, name, sha256],
    queryFn: () => catalogueFile({ data: { id, name } }),
  })

type PackSkillChoice = { bagId: string; slug: string; name: string }

// Under the key of the bags: the plan and the bag say who may read these.
export const packSkillQuery = (skill: PackSkillChoice) =>
  queryOptions({
    ...shared,
    queryKey: [...BAG_KEY, "pack-skill", skill],
    queryFn: () => packSkill({ data: skill }),
  })

export const packSkillFileQuery = (
  skill: PackSkillChoice,
  file: string,
  sha256: string
) =>
  queryOptions({
    ...shared,
    queryKey: [...BAG_KEY, "pack-skill-file", skill, file, sha256],
    queryFn: () => packSkillFile({ data: { ...skill, file } }),
  })
