import { readdir } from "node:fs/promises"
import { join } from "node:path"
import { CLI_NAME } from "@agentbag/contract"
import { lookAt } from "../disk.ts"
import { adapterOf } from "./adapter.ts"
import { sharedSkills } from "./folders.ts"
import { COPILOT_FORM, type HookFiles, hooks } from "./hooks.ts"
import { instructions } from "./instructions.ts"
import { mcpServers } from "./mcp.ts"
import { jsonDialect } from "./mcp-json.ts"
import type { Adapter, Place } from "./types.ts"

/** The files of a folder in which each may hold hooks. */
export async function filesIn(folder: string): Promise<string[]> {
  const isLink = (await lookAt(folder))?.isSymbolicLink()
  const names = isLink ? [] : await readdir(folder).catch(() => [])
  const own = names.filter((name) => name.endsWith(".json")).sort()
  return own.map((name) => join(folder, name))
}

export function copilotHooks({ home }: Place): HookFiles {
  const root = home.agents.copilot
  const folder = join(root, "hooks")
  const target = join(folder, `${CLI_NAME}.json`)
  return {
    agent: "copilot",
    files: async () => [
      ...(await filesIn(folder)),
      join(root, "settings.json"),
    ],
    target,
    label: `hooks in ${root}`,
    form: COPILOT_FORM,
  }
}

export function copilotMcp({ home }: Place) {
  const path = join(home.agents.copilot, "mcp-config.json")
  return jsonDialect({ agent: "copilot", path })
}

export function copilot(place: Place): Adapter {
  const root = place.home.agents.copilot
  return adapterOf(place, "copilot", async () => [
    sharedSkills(place),
    instructions(place, {
      agent: "copilot",
      path: join(root, "copilot-instructions.md"),
    }),
    mcpServers(place, copilotMcp(place)),
    hooks(place, copilotHooks(place)),
  ])
}
