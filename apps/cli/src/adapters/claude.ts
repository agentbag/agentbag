import { join } from "node:path"
import { adapterOf } from "./adapter.ts"
import { claudeMemory, ownSkills } from "./folders.ts"
import { CLAUDE_FORM, type HookFiles, hooks } from "./hooks.ts"
import { instructions } from "./instructions.ts"
import { mcpServers } from "./mcp.ts"
import { jsonDialect } from "./mcp-json.ts"
import { claudeProjects } from "./memory.ts"
import type { Adapter, Place } from "./types.ts"

export function claudeHooks({ home }: Place): HookFiles {
  const target = join(home.agents.claude, "settings.json")
  return {
    agent: "claude",
    files: async () => [target],
    target,
    label: `hooks in ${target}`,
    form: CLAUDE_FORM,
  }
}

export function claudeMcp({ home }: Place) {
  const path = join(home.claudeSettings.folder, home.claudeSettings.file)
  return jsonDialect({ agent: "claude", path, lock: `${path}.lock` })
}

export function claude(place: Place): Adapter {
  const root = place.home.agents.claude
  return adapterOf(place, "claude", async () => [
    ownSkills(place, "claude"),
    instructions(place, {
      agent: "claude",
      path: join(root, "CLAUDE.md"),
    }),
    mcpServers(place, claudeMcp(place)),
    hooks(place, claudeHooks(place)),
    ...(place.partsOff.includes("memory")
      ? []
      : (await claudeProjects(place)).map((project) =>
          claudeMemory(place, project)
        )),
  ])
}
