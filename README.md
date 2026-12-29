<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/brand/logo-on-dark.svg">
    <img src="apps/web/public/brand/logo.svg" alt="AgentBag" width="230">
  </picture>
</p>

<p align="center">One setup for all your coding agents, on every machine.<br>Open source, on your own server.</p>

<p align="center">
  <a href="https://www.npmjs.com/package/agentbag"><img src="https://img.shields.io/npm/v/agentbag?label=agentbag&color=ff5321" alt="agentbag on npm"></a>
  <a href="#whats-in-this-repository"><img src="https://img.shields.io/badge/server-AGPL--3.0-blue" alt="Server: AGPL-3.0"></a>
  <a href="#whats-in-this-repository"><img src="https://img.shields.io/badge/tool-MIT-blue" alt="Tool: MIT"></a>
</p>

What a coding agent does on your code depends on its setup: the skills you wrote, your instructions, the MCP servers, the hooks. Today that setup is a pile of files in dotfolders on one laptop. Your second machine has an older copy, Codex and Copilot never got the skills you wrote for Claude Code, and a new laptop starts from nothing.

AgentBag keeps the setup in one place, a **bag** on a server you run. One command puts it on a machine and keeps it in sync, for Claude Code, Codex, Copilot CLI and [14 more agents](docs/agents.md). Every change is a version that you can read as a diff and take back.

This repository is all of it: the server with its dashboard, and the command line tool. It runs in Docker, with its own PostgreSQL. There are no plans and no limits on bags or machines, and nothing is sent to us.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/bag-dark.png">
  <img src="docs/images/bag-light.png" alt="The dashboard: a bag with eight skills, some written by the owner and some from a pack, under a bar that moves between skills, instructions and MCP servers">
</picture>

## Start

You need Docker with Compose.

```sh
git clone https://github.com/agentbag/agentbag.git
cd agentbag
cp .env.example .env
```

Open `.env` and set the two secrets. The file says how to make each one (`openssl rand -hex 32` and `openssl rand -hex 24`). Then:

```sh
docker compose up -d --build
docker compose exec web node migrate/account.mjs add you@example.com
```

The last command prints a link where you choose your password. The dashboard is on `http://localhost:3000`.

Now put your setup into it. On the same computer, with Node.js 22.12 or newer:

```sh
npx agentbag setup --server http://localhost:3000
```

```
Open http://localhost:3000/device
and enter the code NPJS-ZRNP
Signed in as sam@example.com.
AgentBag will keep this in sync with your bag "Personal" on http://localhost:3000,
from now on and without asking again:
  Claude Code, /home/sam/.claude/skills
    3 skills: database-migrations, dependency-upgrades, release-notes
    3 files, 1.4 KB
  Claude Code, /home/sam/.claude/CLAUDE.md
    1 instructions: claude
    1 files, 245 bytes
  Codex, /home/sam/.codex/AGENTS.md
    nothing yet
  ...
Start syncing with http://localhost:3000? [Y/n] y
Synced: 4 sent, 19 received.
This machine is set up. See agentbag status.
```

`setup` signs the machine in, which tells the server the machine's name, its system and the agents it has. Then it lists what it found and asks once. None of your files is sent or changed before your yes.

After that a sync starts by itself with each session of Claude Code, Codex, Copilot CLI and the other agents that have session hooks. Codex asks you once to trust the hook. For the rest, and whenever you like, there is `agentbag sync`.

`npm install -g agentbag` gives you the short `agentbag` command used on this page; `npx agentbag` in front does the same. No Node.js on a machine? `curl -fsSL https://agentbag.dev/install.sh | sh`, or `irm https://agentbag.dev/install.ps1 | iex` in PowerShell, installs the tool with a Node.js of its own and syncs nothing.

That is enough to try it on one computer. For your other machines the server needs a domain with https. [docs/self-hosting.md](docs/self-hosting.md) has the steps, with a three-line Caddy file and the nginx block. Each machine then runs `npx agentbag setup --server https://bag.example.com`.

## What it does

### One bag, every agent

Write a skill once. AgentBag puts it where each agent looks: `~/.claude/skills` for Claude Code, `~/.agents/skills` for the agents that read that shared folder. An MCP server is written into each agent's settings in that agent's format, with a name such as `${GITHUB_TOKEN}` where its secret was.

Instructions and hooks are not spread around by themselves. What `setup` finds in one agent's instructions file stays that agent's: it moves into a marked block there, a backup is kept, and what you write outside the block later is never touched. The bag's shared instructions go to every agent that has such a file. A hook found on a machine stays with the agent it came from.

[docs/agents.md](docs/agents.md) says what each agent can hold.

### Every change is a version

A sync from a machine, an edit on the dashboard, a pack update: each one makes a version. Open it to see what changed, and restore one file or the whole bag. `agentbag undo` takes back the last change from a terminal.

When two machines change the same file, one of them becomes the bag's version and the other is kept beside it in the history, where you can bring it back. Nobody is asked anything in the middle of their work. The history goes back one year.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/diff-dark.png">
  <img src="docs/images/diff-light.png" alt="An earlier version of the bag, opened: the diff of one skill, with buttons to restore the file or the whole version">
</picture>

### Skills and MCP servers, found and added in place

The dashboard lists skills from public collections, each with its licence, and the servers of the official [MCP Registry](https://registry.modelcontextprotocol.io). Skills can be filtered by subject, servers by how they run. Adding one puts it into the bag, and the next sync puts it on your machines.

All of it is other people's work. A skill is pinned to one version and scanned for secrets, hidden characters and unsafe paths, but nobody has tested it. An MCP server is not checked at all. The dashboard says so where you add them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/mcp-dark.png">
  <img src="docs/images/mcp-light.png" alt="The MCP servers screen: the registry's servers with their pictures, three of them already in the bag">
</picture>

### Each machine decides

A work laptop does not need your personal hooks. Each machine picks the agents the bag goes into and what it syncs: skills, instructions, MCP servers, hooks, Claude Code's memory, and the list of your plugins. The last two stay off until you turn them on.

### Packs

A pack is a small set of skills and rules for one job, kept up to date as one thing. The server comes with **Git and quality**. It tells your agents to write commit messages that say what changed, to reproduce a bug before fixing it, and to check their own work before calling it done. It is in [`packs/`](packs), MIT, made to be copied.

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

What a bag holds does act on your machine, because your agents use it: a hook is a command, and a skill is an instruction. That is why it matters who can change your bag. The account has passkeys, two-step login and a list of machines you can sign out, and [SECURITY.md](SECURITY.md) says more.

`agentbag uninstall` takes off what the tool wrote and puts back what was there. A file you changed since the last sync stays.

## What the server does

- It sends nothing to us: no telemetry, no licence check, no update check.
- It reads three things from others, and each has a switch: the list of the MCP Registry, once a day; skills from GitHub, at each start and when you add one by its address; and the small pictures of MCP servers, from GitHub or from the web addresses that their makers gave to the registry, when somebody sees a server for the first time and now and then after that. A picture is never read from an address inside your network. [docs/self-hosting.md](docs/self-hosting.md) names whom it asks and when.
- It never updates itself. You pull and rebuild when you want a new version.
- Everything is in one PostgreSQL database, so a backup is one `pg_dump` and a copy of your `.env`. After a restore your machines notice that the server went back, remove nothing, and send again what it lost. The guide names the two limits of that.
- It is two containers. Idle, they used about 300 MB of memory on our test machine.

## The managed service

[agentbag.dev](https://agentbag.dev) is the same code, run by us, for people who would rather not run a server: we make the backups and install the updates. It also has premium packs, which are not in this repository and cannot be added to your own server. Everything else is here.

## Where it stands

This is version 0.2 and it is young. The server and the tool are tested against each other, in a browser and with real files, on Windows. The tool has had smaller runs on Linux and none yet on macOS. Four agents (Cursor, Kiro, Zed and Junie) are written from their makers' documentation and are not yet confirmed inside the agent itself.

If something breaks, open an issue and add what `agentbag doctor` prints. Take your email and your server's address out of it first.

## What's in this repository

| Folder | What | Licence |
|---|---|---|
| `apps/web` | The server and the dashboard | AGPL-3.0-only |
| `packages/ui` | Shared components | AGPL-3.0-only |
| `apps/cli` | The command line tool | MIT |
| `packages/contract` | What the server and the tool agree on | MIT |
| `packs` | The free packs | MIT |

Everything else is AGPL-3.0-only. Each folder above has its `LICENSE`; [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) names what we copied from others. The name and the logo are not part of these licences, see [TRADEMARKS.md](TRADEMARKS.md).

To change something, start with [CONTRIBUTING.md](CONTRIBUTING.md). To report a security problem, use [SECURITY.md](SECURITY.md) and not a public issue.
