/**
 * Every agent that a bag can go into, by its id. `name` is what people see.
 * `proof` is "run" when the agent's own program has listed what we wrote, and
 * "docs" when the files were only checked against its maker's docs.
 * An installed tool may be older or newer than this list, so an id that is not
 * in it is passed over and never an error.
 */
export const AGENT_INFO = {
  claude: { name: "Claude Code", proof: "run" },
  codex: { name: "Codex", proof: "run" },
  copilot: { name: "Copilot CLI", proof: "run" },
  cursor: { name: "Cursor (Grok Build desktop)", proof: "docs" },
  grok: { name: "Grok Build", proof: "run" },
  gemini: { name: "Gemini CLI", proof: "run" },
  antigravity: { name: "Antigravity", proof: "run" },
  opencode: { name: "OpenCode", proof: "run" },
  devin: { name: "Devin (Windsurf)", proof: "run" },
  cline: { name: "Cline", proof: "run" },
  amp: { name: "Amp", proof: "run" },
  droid: { name: "Factory Droid", proof: "run" },
  kiro: { name: "Kiro", proof: "docs" },
  qwen: { name: "Qwen Code", proof: "run" },
  goose: { name: "Goose", proof: "run" },
  zed: { name: "Zed", proof: "docs" },
  junie: { name: "Junie", proof: "docs" },
} as const satisfies Record<string, { name: string; proof: "run" | "docs" }>

export type Agent = keyof typeof AGENT_INFO
export const AGENTS = Object.keys(AGENT_INFO) as [Agent, ...Agent[]]

export const AGENT_NAMES = Object.fromEntries(
  AGENTS.map((agent) => [agent, AGENT_INFO[agent].name])
) as Record<Agent, string>

/** The agents that may be called supported without a word on the proof. */
export const PROVEN_AGENTS: Agent[] = AGENTS.filter(
  (agent) => AGENT_INFO[agent].proof === "run"
)

/** The agents that can improve a skill after a session. */
export const SKILL_UPDATE_AGENTS = ["claude", "codex", "copilot"] as const
export type SkillUpdateAgent = (typeof SKILL_UPDATE_AGENTS)[number]
