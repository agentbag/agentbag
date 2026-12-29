import { AGENTS, type Agent, type HookEvent } from "@agentbag/contract"

/** The instructions that every agent reads: `instructions/shared.md`. */
export const SHARED_INSTRUCTIONS = "shared"

/** The agents that also read a file of their own. Cursor has none. */
export const INSTRUCTION_AGENTS = AGENTS.filter((agent) => agent !== "cursor")

/** The folder of the files that hooks run, in the bag. */
export const HOOK_SCRIPTS = "hooks/scripts"

/** The agents that run the hooks of a bag. The others have no such thing. */
export const HOOK_AGENTS = [
  "claude",
  "codex",
  "copilot",
  "cursor",
  "grok",
  "gemini",
  "devin",
  "droid",
  "qwen",
  "junie",
] as const satisfies Agent[]

/** What a hook waits for, in words. */
export const HOOK_MOMENTS = {
  "session-start": "When a session starts",
  "session-end": "When a session ends",
  "pre-tool-use": "Before a tool runs",
  "post-tool-use": "After a tool runs",
  "user-prompt": "When you send a prompt",
  stop: "When the agent stops",
} satisfies Record<HookEvent, string>
