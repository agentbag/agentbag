/**
 * What a bag consists of, by the first word of its paths. Each machine has each
 * part on or off.
 */
export const BAG_PARTS = [
  "skills",
  "instructions",
  "mcp",
  "hooks",
  "memory",
] as const
export type BagPart = (typeof BAG_PARTS)[number]

export const PART_NAMES: Record<BagPart, string> = {
  skills: "Skills",
  instructions: "Instructions",
  mcp: "MCP servers",
  hooks: "Hooks",
  memory: "Memory",
}

/** Off on a new machine: memory is synced only after the user said yes. */
export const DEFAULT_PARTS_OFF: readonly BagPart[] = ["memory"]
