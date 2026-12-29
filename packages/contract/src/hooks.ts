import { z } from "zod"
import { ItemName } from "./paths.ts"
import { CLI_NAME } from "./product.ts"

/** The bag's `hooks/scripts` folder, in a hook's command. */
// biome-ignore lint/suspicious/noTemplateCurlyInString: adapters expand it
export const BAG_HOOKS_PLACEHOLDER = "${BAG_HOOKS}"

/**
 * What a hook's command starts with when the tool itself runs a script of
 * `hooks/scripts`. Such a hook works on every system without a shell, Node or
 * Python of the user's own: `agentbag run-hook <script>.mjs`.
 */
export const RUN_HOOK = `${CLI_NAME} run-hook`
export const HOOK_SCRIPT_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*\.mjs$/

/** The script that the tool runs for this command. `null` for any other one. */
export function hookScriptOf(command: string): string | null {
  const script = command.startsWith(`${RUN_HOOK} `)
    ? command.slice(RUN_HOOK.length + 1)
    : ""
  return HOOK_SCRIPT_NAME.test(script) ? script : null
}

export const HOOK_EVENTS = [
  "session-start",
  "session-end",
  "pre-tool-use",
  "post-tool-use",
  "user-prompt",
  "stop",
] as const
export type HookEvent = (typeof HOOK_EVENTS)[number]

const fields = {
  name: ItemName,
  matcher: z.string().optional(),
  command: z.string().min(1),
  timeoutSec: z.number().positive().optional(),
  /** The agents the hook is for. All of them when it is not set. */
  agents: z.array(z.string()).optional(),
}

/**
 * A hook as it is read. The event may be one this tool does not know, and
 * unknown keys are kept: a tool that writes the file back deletes nothing.
 */
export const HookDef = z.looseObject({ ...fields, event: z.string() })
export type HookDef = z.infer<typeof HookDef>

/** A hook as it is written into a bag. */
export const HookDefInput = z.strictObject({
  ...fields,
  event: z.enum(HOOK_EVENTS),
})
export type HookDefInput = z.infer<typeof HookDefInput>
