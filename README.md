<p align="center">
  <a href="https://agentbag.dev">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/brand/logo-on-dark.svg">
      <img src="apps/web/public/brand/logo.svg" alt="AgentBag" width="260">
    </picture>
  </a>
</p>

<h3 align="center">One setup for all your coding agents, on every machine.</h3>

<p align="center">
  <a href="#start">Start</a> ·
  <a href="docs/self-hosting.md">Self-hosting</a> ·
  <a href="docs/agents.md">Agents</a> ·
  <a href="SECURITY.md">Security</a> ·
  <a href="https://whop.com/agentbag/agentbag-community/">Community</a> ·
  <a href="https://agentbag.dev">Website</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/agentbag"><img src="https://img.shields.io/npm/v/agentbag?label=npm&color=ff5321" alt="agentbag on npm"></a>
  <a href="#whats-in-this-repository"><img src="https://img.shields.io/badge/server-AGPL--3.0-blue" alt="Server: AGPL-3.0"></a>
  <a href="#whats-in-this-repository"><img src="https://img.shields.io/badge/tool-MIT-blue" alt="Tool: MIT"></a>
  <a href="https://whop.com/agentbag/agentbag-community/"><img src="https://img.shields.io/badge/community-join_free-ff5321" alt="Community: join free"></a>
</p>

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/bag-dark.png">
  <img src="docs/images/bag-light.png" alt="The dashboard: a bag with eight skills, some written by the owner and some from a pack, under a bar that moves between skills, instructions and MCP servers">
</picture>
</p>

Your coding agent is only as good as its setup: the skills you wrote, your instructions, the MCP servers, the hooks. Today that is a pile of files in dotfolders on one laptop. The second machine has an older copy, Codex never got the skills you wrote for Claude Code, and a new laptop starts from nothing.

AgentBag keeps the setup in one place, a **bag** on a server you run, and one command puts it on a machine.

- **[One bag, every agent](#one-bag-every-agent).** Claude Code, Codex, Copilot CLI and [14 more](docs/agents.md), each in its own folders and its own format.
- **[Every change is a version](#every-change-is-a-version).** Read it as a diff, take it back with `agentbag undo`.
- **[Skills and MCP servers](#skills-and-mcp-servers-found-and-added-in-place)** to browse and add from the dashboard.
- **[Each machine decides](#each-machine-decides)** what it syncs, and for which agents.
- **Yours.** Two containers in Docker, the server and its PostgreSQL. No plans, no limits on bags or machines, no telemetry.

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

It lists what it found and asks once. None of your files is sent or changed before your yes.

<details>
<summary>What <code>setup</code> prints</summary>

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

`setup` signs the machine in, which tells the server the machine's name, its system and the agents it has. Then it lists what it found and asks.

</details>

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

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/diff-dark.png">
  <img src="docs/images/diff-light.png" alt="An earlier version of the bag, opened: the diff of one skill, with buttons to restore the file or the whole version">
</picture>
</p>

### Skills and MCP servers, found and added in place

The dashboard lists skills from public collections, each with its licence, and the servers of the official [MCP Registry](https://registry.modelcontextprotocol.io). Skills can be filtered by subject, servers by how they run. Adding one puts it into the bag, and the next sync puts it on your machines.

All of it is other people's work. A skill is pinned to one version and scanned for secrets, hidden characters and unsafe paths, but nobody has tested it. An MCP server is not checked at all. The dashboard says so where you add them.

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/mcp-dark.png">
  <img src="docs/images/mcp-light.png" alt="The MCP servers screen: the registry's servers with their pictures, three of them already in the bag">
</picture>
</p>

### Each machine decides

A work laptop does not need your personal hooks. Each machine picks the agents the bag goes into and what it syncs: skills, instructions, MCP servers, hooks, Claude Code's memory, and the list of your plugins. The last two stay off until you turn them on.

### Packs

A pack is a small set of skills and rules for one job, kept up to date as one thing. The server comes with **Git and quality**. It tells your agents to write commit messages that say what changed, to reproduce a bug before fixing it, and to check their own work before calling it done. It is in [`packs/`](packs), MIT, made to be copied.

## What it touches

The tool works in the folders of your agents and in `~/.agentbag`. It does not read the files of your projects, and it leaves your conversations alone unless you turn on skill updates. Files with something that looks like a key are held back. It does not stay running. `agentbag uninstall` takes off what it wrote and puts back what was there.

The server sends us nothing: no telemetry, no licence check, no update check.

A bag holds hooks and skills, and your agents act on them. [SECURITY.md](SECURITY.md) is worth five minutes before you trust it: it has [every folder the tool works in](SECURITY.md#what-the-tool-does-on-your-machine) and [everything the server asks for](SECURITY.md#what-the-server-does).

## Community

<p>
<a href="https://whop.com/agentbag/agentbag-community/">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/community-dark.png">
    <img src="docs/images/community-light.png" alt="Join the AgentBag community: release notes, a chat, help and ideas. Free, on Whop.">
  </picture>
</a>
</p>

The community is on [Whop](https://whop.com/agentbag/agentbag-community/). Joining is free and takes a Whop account. It is new and still small, so your question is read by the people who maintain the code.

| You want to | Go to |
|---|---|
| Ask how something works, or show your setup | [Chat](https://whop.com/agentbag/agentbag-community/) in the community |
| Suggest a skill, a pack or an agent | [Help and ideas](https://whop.com/agentbag/agentbag-community/) in the community, or [an issue](https://github.com/agentbag/agentbag/issues/new/choose) |
| Hear about new versions | [Releases](https://github.com/agentbag/agentbag/releases) (Watch, then Custom, then Releases), or [Announcements](https://whop.com/agentbag/) in the community, readable without joining |
| Report a bug | [An issue](https://github.com/agentbag/agentbag/issues/new/choose), with what `agentbag doctor` prints |
| Report a security problem | [Privately, on GitHub](https://github.com/agentbag/agentbag/security/advisories/new) |

## Where it stands

This is version 0.2 and it is young. The server and the tool are tested against each other, in a browser and with real files, on Windows. The tool has had smaller runs on Linux and none yet on macOS. Four agents (Cursor, Kiro, Zed and Junie) are written from their makers' documentation and are not yet confirmed inside the agent itself.

If you run it on a Mac or use one of those four, tell us how it went. That is the most useful report we can get right now.

## Contributing

Bug reports and small fixes are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) says how to run it from source and what we look for. For anything larger, open an issue first.

## The managed service

[agentbag.dev](https://agentbag.dev) is the same code, run by us, for people who would rather not run a server: we make the backups and install the updates. It also has premium packs, which are not in this repository and cannot be added to your own server. Everything else is here.

## What's in this repository

| Folder | What | Licence |
|---|---|---|
| `apps/web` | The server and the dashboard | AGPL-3.0-only |
| `packages/ui` | Shared components | AGPL-3.0-only |
| `apps/cli` | The command line tool | MIT |
| `packages/contract` | What the server and the tool agree on | MIT |
| `packs` | The free packs | MIT |

Everything else is AGPL-3.0-only. Each folder above has its `LICENSE`; [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) names what we copied from others. The name and the logo are not part of these licences, see [TRADEMARKS.md](TRADEMARKS.md).
