# The agents

What the tool writes for each agent. It follows the place that the agent's maker documents, and where no such place is documented it writes nothing.

"Shared" is `~/.agents/skills`, a folder these agents read themselves. "Sync hook" is one line of ours in the agent's settings that starts a sync when a session starts; where the maker documents an event for the end of a session, a second line sends what changed.

| Agent | Skills | Instructions | MCP servers | The bag's hooks | Sync hook |
|---|---|---|---|---|---|
| Claude Code | `~/.claude/skills` | yes | yes | yes | yes |
| Codex | shared | yes | yes | yes | yes |
| Copilot CLI | shared | yes | yes | yes | yes |
| Cursor | shared | no: personal rules live only in the app's settings | yes | yes | yes |
| Grok Build | shared | yes | yes | yes | yes |
| Gemini CLI | shared | yes | yes | yes | yes |
| Antigravity | shared | yes | yes, without variables | no | yes |
| OpenCode | shared | yes | yes | no | no |
| Devin | shared | yes | yes, without variables | yes | yes |
| Cline | shared | yes | yes, without variables | no | no |
| Amp | shared | yes | yes | no | no |
| Factory Droid | shared | yes | yes | yes | yes |
| Kiro | `~/.kiro/skills` | yes | yes | no | yes |
| Qwen Code | shared | yes | yes | yes | yes |
| Goose | shared | yes | no | no | no |
| Zed | shared | yes | yes, without variables | no | no |
| Junie | shared | yes | yes, without variables | yes | yes |

Memory is synced for Claude Code only, and only after you turn it on.

## Plugins

A plugin is somebody else's program that an agent downloads. The bag holds the list of plugins you use and where they come from, never their files. This part is off on every machine until you say yes there.

| Agent | How it gets a plugin of the bag |
|---|---|
| Claude Code, Copilot CLI, Factory Droid | written into its settings: `enabledPlugins` and `extraKnownMarketplaces` |
| OpenCode | npm packages, written into the plugin list of its settings |
| Codex, Gemini CLI | `agentbag status` shows the command that you run |
| Cursor | you add it in the app |
| All others | not supported |

Written means requested. The agent downloads the plugin at its next start, and the tool cannot see whether it did. This follows the makers' documentation. No plugin has been confirmed inside an agent yet.

Only public sources go into a bag: a GitHub repository, a git address with https and no login in it, or an npm package. The tool cannot tell a private repository on GitHub from a public one, so the name of a private one can reach your bag.

## How far each one was checked

For thirteen of them, the agent's own program listed at least one thing the tool had written: a skill, an MCP server or the instructions. Four are written from their makers' documentation and are not yet confirmed inside the agent: Cursor, Kiro, Zed and Junie.

How the bag's hooks are written, and the variables and headers of an MCP server, follows the makers' documentation for every agent. No agent's own program has confirmed those yet.

An agent that is not on a machine is left alone. `agentbag agents list` shows which ones the tool found, and `agentbag agents off <name>` keeps the bag out of one.

The descriptions in code are in `apps/cli/src/adapters`.
