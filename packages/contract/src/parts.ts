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
  "plugins",
] as const
export type BagPart = (typeof BAG_PARTS)[number]

export const PART_NAMES: Record<BagPart, string> = {
  skills: "Skills",
  instructions: "Instructions",
  mcp: "MCP servers",
  hooks: "Hooks",
  memory: "Memory",
  plugins: "Plugins",
}

/**
 * Off on a new machine: they are synced only after a yes there. Memory is
 * private, and a plugin is a program that runs on the machine.
 */
export const DEFAULT_PARTS_OFF: readonly BagPart[] = ["memory", "plugins"]

/**
 * What a server from before `parts` in its answers knows. It cannot say that a
 * later part is off, so that part is taken as off.
 */
export const FIRST_PARTS: readonly BagPart[] = [
  "skills",
  "instructions",
  "mcp",
  "hooks",
  "memory",
]
