import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { type Agent, CLI_NAME, type HookEvent } from "@agentbag/contract"
import { isObject, type JsonObject, parseJson, valueAt } from "../json-edit.ts"
import { adapterOf } from "./adapter.ts"
import { filesIn } from "./copilot.ts"
import { ownSkills, sharedSkills } from "./folders.ts"
import { CLAUDE_FORM, type HookFiles, type HookForm, hooks } from "./hooks.ts"
import { INSTRUCTIONS_FILE, instructions } from "./instructions.ts"
import { type McpDialect, mcpServers } from "./mcp.ts"
import { type JsonStyle, styledDialect } from "./mcp-json.ts"
import { grokDialect } from "./mcp-toml.ts"
import type { SettingsFile } from "./settings.ts"
import type { Adapter, Place } from "./types.ts"

/** The agents that need no code of their own, only what is said here. */
export type OtherAgent = Exclude<Agent, "claude" | "codex" | "copilot">

/** As the makers' docs describe them. Paths are in the agent's folder. */
type Traits = {
  /** It does not read `~/.agents/skills` everywhere. */
  hasOwnSkills?: true
  mcp?: {
    /** The first that exists, or else the first. */
    files: string[]
    dialect: (file: SettingsFile) => McpDialect
  }
  hooks?: {
    file: string
    form: HookForm
    /** Every file next to it holds hooks too. */
    isFolder?: true
    /** For more than one file, given the agent's folder. */
    split?: (base: string) => Pick<HookFiles, "files" | "split">
  }
}

const styled = (style: JsonStyle) => (file: SettingsFile) =>
  styledDialect(file, style)

/** The lists `mcp.allowed` and `mcp.excluded`, which may hold `*` and `?`. */
function isExcluded({ mcp }: JsonObject, name: string): boolean {
  if (!isObject(mcp)) return false
  const isIn = (list: unknown[]) =>
    list.some((each) => {
      const words = String(each).replace(/[.+^${}()|[\]\\]/g, "\\$&")
      const pattern = words.replaceAll("*", ".*").replaceAll("?", ".")
      return new RegExp(`^${pattern}$`, "s").test(name)
    })
  const { allowed, excluded } = mcp
  return (
    (Array.isArray(excluded) && isIn(excluded)) ||
    (Array.isArray(allowed) && !isIn(allowed))
  )
}

/**
 * Droid has hooks in its settings and in a file of their own. An event in that
 * file replaces the same event in the settings, so a hook of ours goes where
 * the user's hooks of the event are, and we never make that file.
 */
function droidFiles(base: string): Pick<HookFiles, "files" | "split"> {
  const settings = join(base, "settings.json")
  // The second one is read only while the first is not there.
  const ownFile = () =>
    [join(base, "hooks.json"), join(base, "hooks", "hooks.json")].find((path) =>
      existsSync(path)
    )
  const atOf = (file: string) => (file === settings ? ["hooks"] : [])
  const has = (file: string, event: string) => {
    try {
      const value = parseJson(readFileSync(file, "utf8"))
      return valueAt(value, [...atOf(file), event]) !== undefined
    } catch {
      return false
    }
  }
  return {
    files: async () =>
      [ownFile(), settings].filter((each) => each !== undefined),
    split: {
      atOf,
      fileFor(event) {
        const own = ownFile()
        return own && (has(own, event) || !has(settings, event))
          ? own
          : settings
      },
      isOpen(event, file) {
        const other = file === settings ? ownFile() : settings
        return !other || !has(other, event)
      },
    },
  }
}

const GEMINI_STYLE = {
  isOff: isExcluded,
  hasCwd: true,
  http: { key: "httpUrl" },
  sse: { key: "url" },
  variables: { form: "$", in: "all" },
} as const

const events = (
  names: [start: string, end: string, pre: string, post: string, user: string],
  stop: string
): Record<HookEvent, string> => ({
  "session-start": names[0],
  "session-end": names[1],
  "pre-tool-use": names[2],
  "post-tool-use": names[3],
  "user-prompt": names[4],
  stop,
})

const TRAITS: Record<OtherAgent, Traits> = {
  cursor: {
    mcp: {
      files: ["mcp.json"],
      dialect: styled({
        name: "Cursor",
        local: { type: "stdio" },
        http: { key: "url" },
        sse: { key: "url" },
        variables: { form: "env", in: "all" },
      }),
    },
    hooks: {
      file: "hooks.json",
      form: {
        at: ["hooks"],
        isFlat: true,
        events: events(
          [
            "sessionStart",
            "sessionEnd",
            "preToolUse",
            "postToolUse",
            "beforeSubmitPrompt",
          ],
          "stop"
        ),
        timeout: { key: "timeout", perSecond: 1 },
        tools: { Bash: "Shell", Read: "Read", Write: "Write", Grep: "Grep" },
      },
    },
  },
  grok: {
    mcp: { files: ["config.toml"], dialect: grokDialect },
    hooks: {
      file: `hooks/${CLI_NAME}.json`,
      form: CLAUDE_FORM,
      isFolder: true,
    },
  },
  gemini: {
    mcp: {
      files: ["settings.json"],
      dialect: styled({ name: "Gemini CLI", ...GEMINI_STYLE }),
    },
    hooks: {
      file: "settings.json",
      form: {
        ...CLAUDE_FORM,
        events: events(
          [
            "SessionStart",
            "SessionEnd",
            "BeforeTool",
            "AfterTool",
            "BeforeAgent",
          ],
          "AfterAgent"
        ),
        timeout: { key: "timeout", perSecond: 1000 },
        tools: {
          Bash: "run_shell_command",
          Read: "read_file",
          Write: "write_file",
          Edit: "replace",
          Glob: "glob",
          Grep: "grep_search",
          WebFetch: "web_fetch",
          WebSearch: "google_web_search",
        },
      },
    },
  },
  antigravity: {
    mcp: {
      files: ["mcp_config.json"],
      dialect: styled({
        name: "Antigravity",
        hasCwd: true,
        http: { key: "serverUrl" },
      }),
    },
  },
  opencode: {
    mcp: {
      files: ["opencode.json", "opencode.jsonc"],
      dialect: styled({
        name: "OpenCode",
        // Versions before 1.18.24 refuse a file with the deeper place.
        at: ["mcp"],
        deepAt: ["mcp", "servers"],
        local: { type: "local" },
        isList: true,
        env: "environment",
        hasCwd: true,
        http: { key: "url", also: { type: "remote" } },
        variables: { form: "env", in: "all" },
      }),
    },
  },
  devin: {
    mcp: {
      files: ["mcp_config.json"],
      dialect: styled({
        name: "Devin",
        http: { key: "url", also: { transport: "http" } },
        sse: { key: "url", also: { transport: "sse" } },
      }),
    },
    hooks: {
      file: "config.json",
      form: {
        ...CLAUDE_FORM,
        tools: {
          Bash: "exec",
          Read: "read",
          Write: "write",
          Edit: "edit",
          Glob: "glob",
          Grep: "grep",
          WebFetch: "webfetch",
        },
      },
    },
  },
  cline: {
    mcp: {
      files: ["data/settings/cline_mcp_settings.json"],
      dialect: styled({
        name: "Cline",
        http: { key: "url", also: { type: "streamableHttp" } },
        sse: { key: "url", also: { type: "sse" } },
        untyped: "sse",
      }),
    },
  },
  amp: {
    mcp: {
      files: ["settings.json", "settings.jsonc"],
      dialect: styled({
        name: "Amp",
        at: ["amp.mcpServers"],
        http: { key: "url" },
        variables: { form: "$", in: "all" },
      }),
    },
  },
  droid: {
    mcp: {
      files: ["mcp.json"],
      dialect: styled({
        name: "Factory Droid",
        local: { type: "stdio" },
        http: { key: "url", also: { type: "http" } },
        sse: { key: "url", also: { type: "sse" } },
        variables: { form: "$", in: "values" },
      }),
    },
    hooks: { file: "settings.json", form: CLAUDE_FORM, split: droidFiles },
  },
  kiro: {
    hasOwnSkills: true,
    mcp: {
      files: ["settings/mcp.json"],
      dialect: styled({
        name: "Kiro",
        http: { key: "url" },
        variables: { form: "$", in: "values" },
      }),
    },
  },
  qwen: {
    mcp: {
      files: ["settings.json"],
      dialect: styled({ name: "Qwen Code", ...GEMINI_STYLE }),
    },
    hooks: { file: "settings.json", form: CLAUDE_FORM },
  },
  // Its servers are in a YAML file, which this tool does not edit.
  goose: {},
  zed: {
    mcp: {
      files: ["settings.json"],
      dialect: styled({
        name: "Zed",
        at: ["context_servers"],
        http: { key: "url" },
      }),
    },
  },
  junie: {
    mcp: {
      files: ["mcp/mcp.json"],
      dialect: styled({ name: "Junie", http: { key: "url" } }),
    },
    hooks: { file: "config.json", form: CLAUDE_FORM },
  },
}

/** `path` is the file of an earlier run, whose folder may have changed since. */
export function otherMcp({ home }: Place, agent: OtherAgent, path?: string) {
  const { mcp } = TRAITS[agent]
  if (!mcp) return null
  const base = home.agents[agent]
  const files = mcp.files.map((name) => join(base, ...name.split("/")))
  const file = path ?? files.find((each) => existsSync(each)) ?? files[0] ?? ""
  // The folder in between may not be there yet.
  return mcp.dialect({ agent, path: file, ...(path ? {} : { base }) })
}

export function otherHooks(
  { home }: Place,
  agent: OtherAgent,
  path?: string
): HookFiles | null {
  const traits = TRAITS[agent].hooks
  if (!traits) return null
  const target = path ?? join(home.agents[agent], ...traits.file.split("/"))
  return {
    agent,
    files: async () =>
      traits.isFolder ? await filesIn(join(target, "..")) : [target],
    target,
    label: `hooks in ${target}`,
    form: traits.form,
    ...traits.split?.(join(target, "..")),
  }
}

/** The agent's folder, from the place of its hooks in it. */
export function rootOfHooks(agent: OtherAgent, path: string): string {
  const depth = TRAITS[agent].hooks?.file.split("/").length ?? 1
  return join(path, ...Array<string>(depth).fill(".."))
}

export function other(place: Place, agent: OtherAgent): Adapter {
  return adapterOf(place, agent, async () => {
    const base = place.home.agents[agent]
    const name = INSTRUCTIONS_FILE[agent]
    const mcp = otherMcp(place, agent)
    const hookFiles = otherHooks(place, agent)
    return [
      TRAITS[agent].hasOwnSkills
        ? ownSkills(place, agent)
        : sharedSkills(place),
      ...(name
        ? [
            instructions(place, {
              agent,
              path: join(base, ...name.split("/")),
              base,
            }),
          ]
        : []),
      ...(mcp ? [mcpServers(place, mcp)] : []),
      ...(hookFiles ? [hooks(place, hookFiles)] : []),
    ]
  })
}
