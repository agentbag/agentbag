import { AGENTS } from "@agentbag/contract"
import { plural } from "@/components/bag/text"
import type { PackEntry } from "@/server/services/packView"

type Kind = PackEntry["holds"][number]["kind"]

const ONE: Record<Kind, string> = {
  skills: "skill",
  instructions: "instruction file",
  mcp: "MCP server",
  hooks: "hook",
  memory: "memory folder",
  plugins: "plugin",
  other: "other file",
}

/** "3 skills", as the facts of a pack. */
export function holdsFacts(holds: PackEntry["holds"]) {
  return holds.map(({ kind, count }) => ({
    key: kind,
    node: plural(count, ONE[kind]),
  }))
}

/** Which release the bag uses, and why that one. */
export function releaseText({
  pin,
  version,
  held,
}: Pick<NonNullable<PackEntry["inBag"]>, "pin" | "version" | "held">) {
  if (held) return `Stays at ${version}`
  return pin === null
    ? `${version}, follows the latest`
    : `Pinned to ${version}`
}

/** The agents of a pack by name, or in a word when it is for all of them. */
export function agentsText(agents: string[]) {
  return agents.length >= AGENTS.length
    ? "Every supported agent"
    : agents.join(", ")
}
