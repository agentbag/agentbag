import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join, resolve } from "node:path"
import { AGENTS, type Agent } from "@agentbag/contract"
import { isFolder } from "./disk.ts"
import type { Io } from "./io.ts"

export { AGENT_NAMES } from "@agentbag/contract"

/** The folders in which programs keep the settings of this user. */
type Bases = {
  home: string
  /** `~/.config`. Some agents use it on Windows too. */
  config: string
  /** `%APPDATA%` on Windows, otherwise the same as `config`. */
  appData: string
  isWindows: boolean
}

/** The folder of each agent, and the variable that its docs give for it. */
const FOLDERS: Record<
  Agent,
  { variable?: string; path: (bases: Bases) => string }
> = {
  claude: { variable: "CLAUDE_CONFIG_DIR", path: inHome(".claude") },
  codex: { variable: "CODEX_HOME", path: inHome(".codex") },
  copilot: { variable: "COPILOT_HOME", path: inHome(".copilot") },
  cursor: { path: inHome(".cursor") },
  grok: { variable: "GROK_HOME", path: inHome(".grok") },
  gemini: { path: inHome(".gemini") },
  antigravity: { path: inHome(".gemini", "config") },
  opencode: { path: ({ config }) => join(config, "opencode") },
  devin: { path: ({ appData }) => join(appData, "devin") },
  cline: { variable: "CLINE_DIR", path: inHome(".cline") },
  amp: { path: ({ config }) => join(config, "amp") },
  droid: { path: inHome(".factory") },
  kiro: { path: inHome(".kiro") },
  qwen: { variable: "QWEN_HOME", path: inHome(".qwen") },
  goose: {
    path: ({ appData, isWindows }) =>
      isWindows
        ? join(appData, "Block", "goose", "config")
        : join(appData, "goose"),
  },
  zed: {
    path: ({ appData, isWindows }) => join(appData, isWindows ? "Zed" : "zed"),
  },
  junie: { path: inHome(".junie") },
}

function inHome(...names: string[]) {
  return ({ home }: Bases) => join(home, ...names)
}

/**
 * Gemini CLI and Antigravity live in one folder, so it alone does not say which
 * of them is there. These are only made by the one or the other.
 */
const SIGNS: Partial<Record<Agent, string[]>> = {
  gemini: ["settings.json", "projects.json", "installation_id", "tmp"],
  antigravity: [".", "../antigravity-cli", "../antigravity"],
}

/** Where everything is on this machine. */
export type Home = {
  /** The user's home folder. `AGENTBAG_HOME` replaces it in tests. */
  root: string
  /** Our own folder. */
  state: string
  /** Skills for all agents that read the common folder. */
  shared: string
  agents: Record<Agent, string>
  /** Claude Code keeps its MCP servers next to its folder, not in it. */
  claudeSettings: { folder: string; file: string }
}

export function resolveHome({
  env,
  platform,
}: Pick<Io, "env" | "platform">): Home {
  const scratch = absolute(env.AGENTBAG_HOME)
  const root = scratch ?? homedir()
  // A scratch home must not lead back to the folders of the real one.
  const own = scratch ? {} : env
  const isWindows = platform === "win32"
  const config = absolute(own.XDG_CONFIG_HOME) ?? join(root, ".config")
  const bases: Bases = {
    home: root,
    config,
    appData: isWindows
      ? (absolute(own.APPDATA) ?? join(root, "AppData", "Roaming"))
      : config,
    isWindows,
  }
  const agents = Object.fromEntries(
    AGENTS.map((agent) => {
      const { variable, path } = FOLDERS[agent]
      const chosen = variable ? absolute(env[variable]) : undefined
      return [agent, chosen ?? path(bases)]
    })
  ) as Record<Agent, string>
  return {
    root,
    state: join(root, ".agentbag"),
    shared: join(root, ".agents"),
    agents,
    claudeSettings: {
      folder: absolute(env.CLAUDE_CONFIG_DIR) ? agents.claude : root,
      file: ".claude.json",
    },
  }
}

/** A relative path would depend on the folder the tool runs in. */
function absolute(path: string | undefined): string | undefined {
  return path && isAbsolute(path) ? resolve(path) : undefined
}

export async function isInstalled(home: Home, agent: Agent): Promise<boolean> {
  const folder = home.agents[agent]
  const signs = SIGNS[agent]
  if (signs) return signs.some((name) => existsSync(join(folder, name)))
  return isFolder(folder)
}

/** The agents whose folder is on this machine. */
export async function detectAgents(home: Home): Promise<Agent[]> {
  const found = await Promise.all(
    AGENTS.map((agent) => isInstalled(home, agent))
  )
  return AGENTS.filter((_, i) => found[i])
}
