import { join } from "node:path"
import { projectKey } from "@agentbag/contract"
import { isFolder, lookAt, readIfThere } from "../disk.ts"
import { isObject, parseJson } from "../json-edit.ts"
import type { Place } from "./types.ts"

export type Project = { key: string; folder: string }

const MAX_CONFIG_BYTES = 1_000_000

/**
 * The repositories that Claude Code knows on this machine, by the key of their
 * remote. Its settings list the folders it was used in; it names a project's
 * folder after that path. Git itself is not run: a repository's settings can
 * make it start programs.
 */
export async function claudeProjects(place: Place): Promise<Project[]> {
  const { agents, claudeSettings } = place.home
  const settings = await readIfThere(
    join(claudeSettings.folder, claudeSettings.file)
  )
  const value = settings && parseJson(settings.toString("utf8"))
  if (!isObject(value) || !isObject(value.projects)) return []
  const projects: Project[] = []
  const seen = new Set<string>()
  for (const path of Object.keys(value.projects)) {
    const folder = path.replace(/[^a-zA-Z0-9]/g, "-")
    // Claude Code shortens longer names in its own way.
    if (folder.length > 200 || seen.has(folder)) continue
    seen.add(folder)
    if (!(await isFolder(join(agents.claude, "projects", folder)))) continue
    const remote = await originOf(path)
    const key = remote && (await projectKey(remote))
    if (key) projects.push({ key, folder })
  }
  return projects
}

/** The address of `origin` in a repository's own settings. */
async function originOf(repository: string): Promise<string | null> {
  const file = join(repository, ".git", "config")
  try {
    const stats = await lookAt(file)
    if (!stats?.isFile() || stats.size > MAX_CONFIG_BYTES) return null
  } catch {
    return null
  }
  const text = (await readIfThere(file))?.toString("utf8") ?? ""
  let isOrigin = false
  for (const line of text.split(/\r?\n/)) {
    const section = /^\s*\[(.*)\]\s*$/.exec(line)?.[1]
    if (section !== undefined) isOrigin = section === 'remote "origin"'
    const url = isOrigin && /^\s*url\s*=\s*(.+?)\s*$/.exec(line)?.[1]
    if (url) return url.replace(/^"(.*)"$/, "$1")
  }
  return null
}
