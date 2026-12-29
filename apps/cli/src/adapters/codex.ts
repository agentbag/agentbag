import { join } from "node:path"
import { adapterOf } from "./adapter.ts"
import { sharedSkills } from "./folders.ts"
import { CLAUDE_FORM, type HookFiles, hooks } from "./hooks.ts"
import { instructions } from "./instructions.ts"
import { mcpServers } from "./mcp.ts"
import { tomlDialect } from "./mcp-toml.ts"
import type { Adapter, Place } from "./types.ts"

export function codexHooks({ home }: Place): HookFiles {
  const target = join(home.agents.codex, "hooks.json")
  return {
    agent: "codex",
    files: async () => [target],
    target,
    label: `hooks in ${target}`,
    form: CLAUDE_FORM,
  }
}

export function codexMcp({ home }: Place) {
  const path = join(home.agents.codex, "config.toml")
  return tomlDialect({ agent: "codex", path })
}

export function codex(place: Place): Adapter {
  const root = place.home.agents.codex
  return adapterOf(place, "codex", async () => [
    sharedSkills(place),
    instructions(place, {
      agent: "codex",
      path: join(root, "AGENTS.md"),
    }),
    mcpServers(place, codexMcp(place)),
    hooks(place, codexHooks(place)),
  ])
}
