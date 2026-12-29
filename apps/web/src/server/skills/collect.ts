import type { SkillCategory } from "../../lib/skill-categories.ts"
import type { ArchiveEntry } from "./archive.ts"
import { type CheckedSkill, checkSkill } from "./check.ts"
import { readRepository } from "./github.ts"
import { licenceOf, type OpenLicence } from "./licence.ts"
import { type SkillSource, skillsOf } from "./sources.ts"

const LICENCE_FILE =
  /^(?:licen[cs]e|copying)(?:-(?:mit|isc|bsd|apache|apache-2\.0|cc0|cc-by))?(?:\.(?:md|txt))?$/i
/** What a licence asks to be kept with a copy, besides its own text. */
const NOTICE_FILE = /^(?:notice|third[-_ ]party[-_ ]notices?)(?:\.[^/]*)?$/i

export const isLegalFile = (path: string) =>
  LICENCE_FILE.test(path) || NOTICE_FILE.test(path)

/**
 * The files of the skill in `folder`, by their paths in it. The repository's
 * notices go with it, and its licence when the skill has none of its own.
 */
export function skillIn(entries: ArchiveEntry[], folder: string) {
  const start = folder && `${folder}/`
  const own = entries
    .filter(({ path }) => path.startsWith(start))
    .map((entry) => ({ ...entry, path: entry.path.slice(start.length) }))
  const isLicence = ({ path }: ArchiveEntry) => LICENCE_FILE.test(path)
  const hasLicence = own.some(isLicence)
  const legal = entries.filter(
    ({ path }) =>
      (hasLicence ? NOTICE_FILE.test(path) : isLegalFile(path)) &&
      !own.some((entry) => entry.path === path)
  )
  const files = [...own, ...legal]
  return { files, licence: licenceIn(files.filter(isLicence)) }
}

/** `null` when there is none, or one that we do not know. */
function licenceIn(files: ArchiveEntry[]): OpenLicence | null {
  const found = files.map((file) =>
    file.kind === "file"
      ? licenceOf(new TextDecoder().decode(file.bytes))
      : null
  )
  const [first = null] = found
  // Two licences at once are for a person to read.
  return found.every((each) => each === first) ? first : null
}

/** For our own list, which holds large repositories. */
const LIMITS = {
  maxArchiveBytes: 100 * 1024 * 1024,
  maxUnpackedBytes: 1024 * 1024 * 1024,
  maxEntries: 200_000,
  maxKeptBytes: 64 * 1024 * 1024,
  maxKeptFiles: 10_000,
}
const MOST_SECONDS = 300

export type CatalogueSkill = CheckedSkill & {
  repository: string
  path: string
  commit: string
  author: string
  licence: OpenLicence
  category: SkillCategory
}
export type RefusedSkill = {
  repository: string
  path: string
  problems: string[]
}

/** Downloads a source at its commit and checks each of its skills. */
export async function collect(source: SkillSource) {
  const { repository, commit, author, licence } = source
  const [owner = "", repo = ""] = repository.split("/")
  const wanted = skillsOf(source)
  const { commit: found, entries } = await readRepository(
    { owner, repo, ref: commit, path: "" },
    (path) =>
      isLegalFile(path) ||
      wanted.some((each) => path.startsWith(`${each.path}/`)),
    LIMITS,
    MOST_SECONDS
  )
  if (found !== commit) throw new Error(`${repository} is not at ${commit}`)

  const skills: CatalogueSkill[] = []
  const refused: RefusedSkill[] = []
  for (const { path, category } of wanted) {
    const { files, licence: read } = skillIn(entries, path)
    const checked = checkSkill(files)
    const problems = "problems" in checked ? [...checked.problems] : []
    if (read !== licence) {
      problems.push(
        `the licence is ${read ?? "not a known one"}, not ${licence}`
      )
    }
    if ("problems" in checked || problems.length > 0) {
      refused.push({ repository, path, problems })
    } else {
      const about = { repository, path, commit, author, licence, category }
      skills.push({ ...checked.skill, ...about })
    }
  }
  return { skills, refused }
}
