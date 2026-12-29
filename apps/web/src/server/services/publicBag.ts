import type { Manifest, PackRef } from "@agentbag/contract"
import { inArray } from "drizzle-orm"
import { db } from "../db"
import { pack } from "../db/schema"
import {
  filesOf,
  type Group,
  groupItems,
  type Item,
  shortText,
} from "./bagContents"
import { groupsOf } from "./bagView"
import { releasesOf } from "./packs"

/** Anybody can open the page as often as they like, so it stays small. */
const MOST_SKILLS = 60
const MOST_MCP_SERVERS = 30

/** What everybody may see of a bag. Whatever is not named here stays private. */
export type PublicContents = {
  /** `pack` is the name of the pack a skill comes from, `null` for an own one. */
  skills: { name: string; description: string | null; pack: string | null }[]
  /** How many more there are than the ones listed. */
  moreSkills: number
  packs: { slug: string; name: string }[]
  mcpServers: { name: string }[]
  moreMcpServers: number
}

/** Reads only the texts of the items that it lists. */
export async function contentsOf(
  accountId: string,
  { packs: refs, manifest }: { packs: PackRef[]; manifest: Manifest }
): Promise<PublicContents> {
  const releases = await releasesOf(accountId, refs)
  const slugs = releases.map(({ slug }) => slug)
  const rows = await db
    .select({ slug: pack.slug, name: pack.name })
    .from(pack)
    .where(inArray(pack.slug, slugs))
  const names = new Map(rows.map(({ slug, name }) => [slug, name]))
  const packs = slugs.map((slug) => ({ slug, name: names.get(slug) ?? slug }))

  const all = groupItems(
    filesOf(
      releases,
      packs.map(({ name }) => name),
      manifest
    ),
    new Map()
  )
  const skills = itemsOf(all, "skills").filter(isSkill)
  const servers = itemsOf(all, "mcp")
  const listed = [
    ...skills.slice(0, MOST_SKILLS),
    ...servers.slice(0, MOST_MCP_SERVERS),
  ]
  const described = await groupsOf(
    accountId,
    listed.flatMap(({ files }) => files)
  )
  return {
    skills: itemsOf(described, "skills").map(
      ({ title, description, pack }) => ({
        name: shortText(title),
        description: description && shortText(description),
        pack,
      })
    ),
    moreSkills: Math.max(0, skills.length - MOST_SKILLS),
    packs,
    mcpServers: itemsOf(described, "mcp").map(({ title }) => ({
      name: shortText(title),
    })),
    moreMcpServers: Math.max(0, servers.length - MOST_MCP_SERVERS),
  }
}

function itemsOf(groups: Group[], kind: Group["kind"]) {
  const items = groups.find((group) => group.kind === kind)?.items ?? []
  return items.filter(({ change }) => change !== "removed")
}

/** Without this file, no agent takes the folder for a skill. */
function isSkill({ files }: Item) {
  return files.some(
    ({ name, state }) => name === "SKILL.md" && state !== "removed"
  )
}

const KEEP_MS = 60_000
const MOST_KEPT = 500

type Kept = { state: string; until: number; contents: Promise<PublicContents> }

/** What the pages showed last, by handle, on this server. The oldest is first. */
const kept = new Map<string, Kept>()

/**
 * The contents of a handle's page, read at most once a minute. `state` says
 * what they were read from: with another one they are read again at once.
 */
export function remembered(
  handle: string,
  state: string,
  read: () => Promise<PublicContents>
) {
  const found = kept.get(handle)
  if (found?.state === state && found.until > Date.now()) return found.contents
  // Visitors who come while it is read wait for the same answer.
  const entry = { state, until: Date.now() + KEEP_MS, contents: read() }
  entry.contents.catch(() => {
    if (kept.get(handle) === entry) kept.delete(handle)
  })
  kept.delete(handle)
  kept.set(handle, entry)
  const [oldest] = kept.keys()
  if (kept.size > MOST_KEPT && oldest !== undefined) kept.delete(oldest)
  return entry.contents
}
