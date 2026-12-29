/** Packs that tests publish. */
import { randomUUID } from "node:crypto"
import type { PackTier } from "@agentbag/contract"
import { db } from "../db"
import { publish } from "./publish"
import { checkPack } from "./source"

export const newSlug = () => `pack-${randomUUID()}`

type Draft = {
  slug?: string
  version?: string
  tier?: PackTier
  changelog?: string
  files: Record<string, string>
}

/** The files of a pack's folder, with its `pack.json`. */
export function folderOf({
  slug = newSlug(),
  version = "1.0.0",
  tier = "free",
  changelog = `What is new in ${version}`,
  files,
}: Draft) {
  const about = {
    slug,
    name: "Test pack",
    summary: "A pack of a test.",
    tier,
    agents: ["claude", "codex", "copilot"],
    version,
    changelog: { [version]: changelog },
  }
  const texts = { "pack.json": JSON.stringify(about), ...files }
  return new Map(
    Object.entries(texts).map(([path, text]) => [path, Buffer.from(text)])
  )
}

export function draft(pack: Draft & { slug: string }) {
  return checkPack(pack.slug, folderOf(pack))
}

/** Checks and publishes a release, as the script does. */
export function release(pack: Draft & { slug: string }) {
  return publish(draft(pack), db)
}

/** A `SKILL.md` that passes the check. */
export function skill(name: string, body = "Do it with care.") {
  return `---\nname: ${name}\ndescription: Use when a test needs ${name}.\n---\n\n${body}\n`
}
