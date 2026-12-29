# agentbag

One account for the setup of your coding agents: skills, MCP servers, hooks and instructions. This is the command line tool. It puts your setup on a machine and keeps it the same on all of them, for Claude Code, Codex, Copilot CLI, Gemini CLI, Grok Build, OpenCode, Amp and others.

```
npx agentbag setup
```

It needs Node.js 22.12 or newer and an account on [agentbag.dev](https://agentbag.dev). No Node.js? There is an installer that brings its own:

```
curl -fsSL https://agentbag.dev/install.sh | sh     # macOS, Linux
irm https://agentbag.dev/install.ps1 | iex          # Windows, in PowerShell
```

## What `setup` does

1. It signs this machine in. You confirm a code in the browser.
2. It finds the agents on this machine and lists each folder and settings file that would sync, what is in it now, and what is held back. Nothing has been sent at that point.
3. It asks once. After a yes it syncs, and adds a small hook to each agent that has session hooks, so that a new session starts with the newest setup.

## What it reads

- The agents' own folders for personal skills, instructions, MCP servers and hooks, such as `~/.claude`, `~/.codex` and `~/.agents/skills`. The full list for each agent is on [agentbag.dev/docs/install](https://agentbag.dev/docs/install).
- Claude Code's memory files only after a yes: `setup` asks for it by itself, or you give `--memory`.
- The list of your plugins only after a yes of its own, or with `--plugins`: names and public sources, never a plugin's files. It is written into the settings of Claude Code, Copilot CLI, Factory Droid and OpenCode, and the agent downloads the plugins itself. No plugin has been confirmed inside an agent yet.
- The record of a session, for its skills, only if you turn on `agentbag skill-updates` (off by default). Your own agent then reads an excerpt.
- Not your projects, and never your login of Claude, Codex or Copilot.

Files that hold a key or a token are found before anything is sent, and stay on the machine. A token in the settings of an MCP server is replaced by a name such as `${GITHUB_TOKEN}`.

## What it writes

- The same places of your agents. In an instructions file it writes between two marks and leaves the rest alone.
- `~/.agentbag`: its settings, the sign-in of this machine, a list of every file it wrote, and copies of what it replaced.

It talks to agentbag.dev, or to the server you name with `--server`, and to nothing else. It sends no usage statistics.

## Commands

| | |
|---|---|
| `agentbag setup` | sign in, show what will sync, and start |
| `agentbag status` | what is synced and what is not |
| `agentbag sync` | send changes, then receive |
| `agentbag agents on\|off <name>` | which agents of this machine take part |
| `agentbag pack add\|remove <name>` | add or remove a ready-made pack |
| `agentbag undo` | take back the last change |
| `agentbag doctor` | look for problems |
| `agentbag uninstall` | take everything off this machine |

## Remove it

```
npx agentbag uninstall
```

This removes the skills, servers and hooks that the tool wrote, puts back the files it replaced and signs the machine out. A skill that you edited and had not synced stays. Your setup stays in your account until you delete it there.

If you installed the tool with `npm install --global agentbag`, run `npm uninstall --global agentbag` after that. If you used the installer above, run it with `--uninstall` instead, which does both:

```
curl -fsSL https://agentbag.dev/install.sh | sh -s -- --uninstall
iex "& { $(irm https://agentbag.dev/install.ps1) } -Uninstall"
```

## Licence

MIT
