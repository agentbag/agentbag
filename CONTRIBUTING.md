# Contributing

Bug reports and small fixes are welcome. For anything larger, open an issue first, so that you do not write something we cannot take.

Not sure whether something is a bug, or how a part works? Ask in the [community](https://whop.com/agentbag/agentbag-community/), it is free to join. Everybody there and here follows the [code of conduct](CODE_OF_CONDUCT.md).

## Setting up

You need Node 24, pnpm (`corepack enable` installs the version this repository names) and the PostgreSQL 18 programs on your `PATH`.

```sh
pnpm install
cp .env.example .env      # then fill in BETTER_AUTH_SECRET
pnpm db:start             # a throwaway PostgreSQL in .pgdata, on port 54329
pnpm --filter @agentbag/web db:migrate
pnpm packs:publish
pnpm dev                  # http://localhost:3000
pnpm account add you@example.com
```

`pnpm check` runs the types, the linter and all tests. It has to pass.

## What we look for

- One purpose per pull request, with a test that fails without the change.
- Every input goes through a schema in `packages/contract`, which the server and the tool share.
- Every query on a bag, a machine or a version is limited to the signed-in account in the query itself.
- `/api/v1` never changes in a way that breaks an older tool.
- No new dependency unless the change needs it.

## The contributor agreement

The managed service pays for this project, and it runs the same code together with parts that are not open source. For that we need your permission to use your contribution under other licences too. You keep your copyright.

Read `CLA.md`, then tick this line in your first pull request, or write it there:

> I have read the CLA and I agree to it.

If your employer owns what you write, ask them first.
