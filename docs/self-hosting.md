# Running your own server

One small server is enough. You need Docker with Compose, a domain that points at it, and a proxy that adds https. The tool refuses a server without https, except on `localhost`, and browsers allow passkeys only there.

## 1. Settings

```sh
cp .env.example .env
```

Fill in the first three values: `BETTER_AUTH_URL` (your address, such as `https://bag.example.com`), `BETTER_AUTH_SECRET` and `POSTGRES_PASSWORD`. `.env.example` explains every setting.

## 2. Start

```sh
docker compose up -d --build
docker compose ps -a     # web and postgres become "healthy", prepare and catalogue end
```

The image is built from these sources on your server.

## 3. The proxy

The server listens on `127.0.0.1:3000`. With [Caddy](https://caddyserver.com), which gets the certificate itself, this is the whole `Caddyfile`:

```
bag.example.com {
	reverse_proxy 127.0.0.1:3000
}
```

Any other proxy has to do three things: pass `Host` on, send the visitor's address **alone** in `X-Forwarded-For`, and pass `/api/events` on without holding it back. The address counts sign-in attempts, so the proxy must replace what a visitor sends, never add to it. In nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    client_max_body_size 10m;
}
```

## 4. Accounts

```sh
docker compose exec web node migrate/account.mjs add you@example.com
docker compose exec web node migrate/account.mjs reset you@example.com
```

Each prints a link to choose a password. It works once, for 24 hours. Whoever has the link has the account, so send it to nobody else.

With mail set up (`SMTP_HOST`, `MAIL_FROM`), the first person can also sign up in the browser. After that, sign-up is closed; `SIGNUP=open` keeps it open. Until somebody has confirmed an address through the mailed link, the newest sign-up takes the place of an earlier one, so there is never more than one. Do not leave a new server without an account when it has mail: the first stranger to confirm one could take it. When in doubt, or when your link stopped working because somebody else signed up, use `account add` above: it closes sign-up at once.

## 5. Your machines

```sh
npx agentbag setup --server https://bag.example.com
```

The machine remembers the address. From then on `agentbag sync`, `status` and the rest go to your server, also after `logout` and `login`.

## Backup and restore

Everything is in the database. Keep a copy of `.env` too, somewhere else: without `BETTER_AUTH_SECRET` nobody's two-step login works.

```sh
docker compose exec -T postgres pg_dump -U agentbag -Fc agentbag > agentbag.dump
```

Run it every night with `cron` and copy the file to another computer. To restore:

```sh
docker compose stop web
docker compose exec -T postgres dropdb -U agentbag --if-exists --force agentbag
docker compose exec -T postgres createdb -U agentbag agentbag
docker compose exec -T postgres pg_restore -U agentbag -d agentbag --exit-on-error < agentbag.dump
docker compose up -d
```

Your machines need nothing after a restore, except that one connected after the backup has to sign in again with `agentbag login`. At its next sync each one notices that the server went back, removes nothing, and sends again what the server lost, so work synced after the backup comes back from the machines that have it. Where the restored bag has another version of a file, that one is used, and the machine's version is in the bag's history. What each machine syncs stays as it was last chosen on that machine; a choice you make on the website before its next sync has to be made again.

Two limits: a pack that you added after the backup comes back as files of your own, so remove those before you add the pack again. A machine that was offline for longer than the server keeps the history may not notice the restore, and then removes what only it had: sync every machine soon after a restore.

Try it once before you need it.

## Updating

Nothing updates by itself. When you want a new version, make a backup, then:

```sh
git pull
docker compose up -d --build
```

The tables are updated at the start. There is no way back to an older version except the backup.

PostgreSQL stays at the version in `compose.yml`. A newer 18.x only needs the new number there. Going to 19 needs a dump and a restore.

## What the server connects to

Nothing is ever sent to agentbag.dev or to us: no usage numbers, no licence check, no update check. Besides your database, the server asks these, and no others:

| Address | When | What it sends | To switch it off |
|---|---|---|---|
| `registry.modelcontextprotocol.io`, the official MCP Registry | At the first start and once a day, for the MCP servers screen | The request for the list, nothing about you | `MCP_REGISTRY_URL=` (nothing after the `=`). The screen goes too; servers can still be added by hand |
| `github.com`, `avatars.githubusercontent.com` and the web addresses that makers of MCP servers gave to the registry for their picture | When somebody sees a server of the catalogue for the first time, for the small picture beside its name. Again when somebody sees it after a month, or after an hour to three days if there was none. Your server reads it and keeps it, so no browser is sent there | The request for the picture, nothing about you or who looks. | `MCP_PICTURES=off`. Each server then shows a letter. Without the registry there are no pictures either |
| `codeload.github.com` | At each `docker compose up`, for the skill catalogue, and when somebody adds a skill by its GitHub address | The name of the public repository | `SKILLS_FROM_GITHUB=off`. The skills that are there stay |
| Your mail server | When a mail is sent | The mail | Leave `SMTP_HOST` out |
| `challenges.cloudflare.com` | At sign-up, only with Turnstile keys. The browser loads a script from there too | The answer to the check | Leave the keys out |

With `BOT_SIGNING_KEY` set, the requests to the MCP Registry, to GitHub and for pictures also carry your server's address and a signature, so that those sites can check who asks. Without it they carry neither.

Building the image also downloads Node, PostgreSQL and the npm packages, as any build does.

**On your machines** the tool talks only to the server you name with `--server`. Without `--server`, a machine that was never set up goes to agentbag.dev, so give the address the first time. `npx agentbag` comes from npm. The installer for machines without Node is on your own server too, and takes the tool from npm and Node from nodejs.org:

```sh
curl -fsSL https://bag.example.com/install.sh | sh            # macOS, Linux
irm https://bag.example.com/install.ps1 | iex                 # Windows, in PowerShell
agentbag setup --server https://bag.example.com
```

To read the catalogue again without a restart: `docker compose run --rm catalogue`.
