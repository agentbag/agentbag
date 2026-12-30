# Security

## Reporting a problem

Please do not open a public issue. On GitHub, open the **Security** tab of this repository and choose **Report a vulnerability**: only the maintainers see the report.

Say what somebody could do with it, how to repeat it, and which version or commit you looked at. We answer in the report, and name you in the advisory if you like.

Fixes go into the newest version only.

## What to know before you trust it

- **A bag can hold hooks, MCP servers and skills, and your agents run or follow them.** Whoever can change your bag can change what your agents do on your machines. That is true of the managed service, of your own server and of a stolen account. So use a passkey or two-step login, and look at the history, where every change is a version that can be undone.
- **The server can read the files of a bag.** It needs to for the diffs, the secret check and the dashboard. They are not end-to-end encrypted.
- **Secrets are held back, not guaranteed to be found.** The tool and the server look for known key formats, private keys and long random values. A secret in an unusual form can pass.
- **The server cannot open a connection to your machine.** The tool asks the server, never the other way round. It syncs only folders that setup listed.
- **Each machine has a credential of its own.** It works for syncing alone, and removing the machine in the dashboard ends it.

## What the tool does on your machine

It reads and writes, in your home folder:

| Where | What |
|---|---|
| The folders of the agents it finds, such as `~/.claude`, `~/.codex`, `~/.copilot`, and `~/.agents/skills` | Your skills, the MCP servers and hooks in the settings, and your personal instructions, where the bag's part stands in a marked block |
| `~/.claude.json` | Claude Code's MCP servers, and nothing else in that file |
| The same settings | A hook of its own that starts a sync when a session starts, and a second one when it ends, for agents that have such hooks |
| The settings of Claude Code, Copilot CLI, Factory Droid and OpenCode | Only after a yes, or with `--plugins`: which plugins you use and their public sources. The agent downloads them itself. No plugin has been confirmed inside an agent yet ([details](docs/agents.md#plugins)) |
| `~/.claude/projects/*/memory` | Only after a yes: `setup` asks for it by itself, or you give `--memory` |
| `~/.agentbag` | The address of the server, this machine's credential, a list of every file it wrote, backups of what it replaced, the hook scripts and the copy of the tool that they run |

It does not

- read the files of your projects. If memory is on it looks up each project's Git address, to match its memory on your other machines;
- read your conversations. Skill updates are the one exception. They are off until you turn them on. Then your own agent gets an excerpt of the session, without the secrets found in it, and it goes to the maker of that agent, not to your server;
- send the logins of your agents. Files with something that looks like a key are held back;
- stay running. It starts when you run it or when a session starts or ends, syncs, and exits;
- talk to anybody but the server you name with `--server` (without it, a new machine goes to agentbag.dev);
- accept connections. The server cannot reach your machine, it only answers.

What a bag holds does act on your machine, because your agents use it: a hook is a command, and a skill is an instruction. That is why it matters who can change your bag. The account has passkeys, two-step login and a list of machines you can sign out.

`agentbag uninstall` takes off what the tool wrote and puts back what was there. A file you changed since the last sync stays.

## What the server does

- It sends nothing to us: no telemetry, no licence check, no update check.
- It reads three things from others, and each has a switch: the list of the MCP Registry, once a day; skills from GitHub, at each start and when you add one by its address; and the small pictures of MCP servers, from GitHub or from the web addresses that their makers gave to the registry, when somebody sees a server for the first time and now and then after that. A picture is never read from an address inside your network. [docs/self-hosting.md](docs/self-hosting.md) names whom it asks and when.
- It never updates itself. You pull and rebuild when you want a new version.
- Everything is in one PostgreSQL database, so a backup is one `pg_dump` and a copy of your `.env`. After a restore your machines notice that the server went back, remove nothing, and send again what it lost. The guide names the two limits of that.
- It is two containers. Idle, they used about 300 MB of memory on our test machine.
