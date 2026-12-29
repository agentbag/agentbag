import { describe, expect, test } from "vitest"
import {
  BAG_HOOKS_PLACEHOLDER,
  canonicalJson,
  HOOK_EVENTS,
  HookDef,
  HookDefInput,
  MCP_TRANSPORTS,
  McpServer,
  McpServerInput,
  placeholdersIn,
  scanForSecrets,
  stripMcpSecrets,
} from "../src/index.ts"
import { $, fake, fakeUuid, HEX } from "./fake.ts"

const token = `ghp_${fake(36)}`
const opaque = fake(32, HEX)

const stdio = (rest: Partial<McpServer>): McpServer => ({
  name: "my-server",
  transport: "stdio",
  command: "npx",
  ...rest,
})
const http = (rest: Partial<McpServer>): McpServer => ({
  name: "my-server",
  transport: "http",
  url: "https://mcp.example.com/mcp",
  ...rest,
})

describe("McpServer", () => {
  test.each(["github", "My.Server_2", "a"])("accepts the name %s", (name) => {
    expect(McpServer.safeParse(stdio({ name })).success).toBe(true)
  })

  test.each(["", "-x", "a b", "a/b", "x".repeat(65)])(
    "refuses the name %j",
    (name) => {
      expect(McpServer.safeParse(stdio({ name })).success).toBe(false)
    }
  )

  test("needs a command for stdio and an address for the others", () => {
    const bare = { name: "a" }
    expect(McpServer.safeParse({ ...bare, transport: "stdio" }).success).toBe(
      false
    )
    expect(McpServer.safeParse({ ...bare, transport: "http" }).success).toBe(
      false
    )
    expect(
      McpServer.safeParse({ ...bare, transport: "sse", url: "https://a.b" })
        .success
    ).toBe(true)
  })

  test("reads a transport and keys of a later tool, and keeps them", () => {
    const later = {
      ...stdio({ cwd: "/srv" }),
      transport: "socket",
      timeout: 5,
      oauth: { scopes: ["a"] },
    }
    expect(McpServer.parse(later)).toEqual(later)
    // A transport we do not know may need neither a command nor a url.
    expect(McpServer.parse({ name: "a", transport: "socket" })).toEqual({
      name: "a",
      transport: "socket",
    })
    const { command, ...edited } = McpServer.parse({ ...later, args: ["-v"] })
    expect(command).toBe("npx")
    expect(JSON.parse(canonicalJson(edited))).toMatchObject({
      timeout: 5,
      oauth: { scopes: ["a"] },
    })
  })

  test("is written with a known transport and the right types", () => {
    const parse = (rest: object) =>
      McpServerInput.safeParse({ ...stdio({}), url: "https://a.b", ...rest })
        .success
    for (const transport of MCP_TRANSPORTS)
      expect(parse({ transport })).toBe(true)
    expect(parse({ cwd: "/srv", timeout: 5 })).toBe(true)
    for (const bad of [
      { transport: "socket" },
      { command: undefined },
      { args: "-v" },
      { env: { PORT: 1 } },
      { cwd: 1 },
    ])
      expect(parse(bad)).toBe(false)
  })
})

test("placeholdersIn lists each name once, in order", () => {
  expect(placeholdersIn(`${$("B")}:${$("A_1")}@${$("B")}`)).toEqual([
    "B",
    "A_1",
  ])
  expect(placeholdersIn(`$HOME ${$("")} ${$("1A")} $(x) plain`)).toEqual([])
})

describe("stripMcpSecrets", () => {
  test("replaces credentials in env and keeps plain settings", () => {
    const { server, variables } = stripMcpSecrets(
      stdio({
        env: {
          LOG_LEVEL: "debug",
          API_KEY: "short",
          dbPassword: "hunter2",
          EXTRA: token,
          MAX_TOKENS: "4096",
          USE_AUTH: "true",
          AUTHOR: "Ada",
          EMPTY_TOKEN: "",
        },
      })
    )
    expect(server.env).toEqual({
      LOG_LEVEL: "debug",
      API_KEY: $("MY_SERVER_API_KEY"),
      dbPassword: $("MY_SERVER_DB_PASSWORD"),
      EXTRA: $("MY_SERVER_EXTRA"),
      MAX_TOKENS: "4096",
      USE_AUTH: "true",
      AUTHOR: "Ada",
      EMPTY_TOKEN: "",
    })
    expect([...variables].sort()).toEqual([
      "MY_SERVER_API_KEY",
      "MY_SERVER_DB_PASSWORD",
      "MY_SERVER_EXTRA",
    ])
  })

  test("keeps the scheme of an authorization header", () => {
    const { server, variables } = stripMcpSecrets(
      http({
        headers: {
          Authorization: `Bearer ${opaque}`,
          "X-API-Key": opaque,
          Cookie: "sid=1",
          Accept: "application/json",
        },
      })
    )
    expect(server.headers).toEqual({
      Authorization: `Bearer ${$("MY_SERVER_AUTHORIZATION")}`,
      "X-API-Key": $("MY_SERVER_X_API_KEY"),
      Cookie: $("MY_SERVER_COOKIE"),
      Accept: "application/json",
    })
    expect(variables).toHaveLength(3)
  })

  test("replaces credentials in args, in every way they are written", () => {
    const { server } = stripMcpSecrets(
      stdio({
        args: [
          "-y",
          "@acme/auth-server@1.2.3",
          "--port",
          "8080",
          "--api-key",
          opaque,
          `--token=${opaque}`,
          "-e",
          `GITHUB_TOKEN=${token}`,
          "--env=DB_PASSWORD=hunter2",
          "--header",
          `Authorization: Bearer ${opaque}`,
          "--header",
          "Accept: text/plain",
          "postgres://app:hunter2@localhost:5432/app",
          token,
        ],
      })
    )
    expect(server.args).toEqual([
      "-y",
      "@acme/auth-server@1.2.3",
      "--port",
      "8080",
      "--api-key",
      $("MY_SERVER_API_KEY"),
      `--token=${$("MY_SERVER_TOKEN")}`,
      "-e",
      `GITHUB_TOKEN=${$("MY_SERVER_GITHUB_TOKEN")}`,
      `--env=DB_PASSWORD=${$("MY_SERVER_DB_PASSWORD")}`,
      "--header",
      `Authorization: Bearer ${$("MY_SERVER_AUTHORIZATION")}`,
      "--header",
      "Accept: text/plain",
      `postgres://app:${$("MY_SERVER_PASSWORD")}@localhost:5432/app`,
      $("MY_SERVER_SECRET"),
    ])
  })

  test("does not take the flag after a switch for its value", () => {
    const args = ["--auth", "--port", "80", "--token"]
    expect(stripMcpSecrets(stdio({ args })).server.args).toEqual(args)
  })

  test("replaces keys in the query and user part of the address", () => {
    const url = `https://user:${opaque}@mcp.example.com:8443/v1/mcp?region=eu&exaApiKey=${opaque}&q=${token}#top`
    expect(stripMcpSecrets(http({ url }))).toEqual({
      server: http({
        url: `https://user:${$("MY_SERVER_PASSWORD")}@mcp.example.com:8443/v1/mcp?region=eu&exaApiKey=${$("MY_SERVER_EXA_API_KEY")}&q=${$("MY_SERVER_Q")}#top`,
      }),
      variables: ["MY_SERVER_PASSWORD", "MY_SERVER_EXA_API_KEY", "MY_SERVER_Q"],
      dropped: [],
    })
    expect(
      stripMcpSecrets(http({ url: `https://${opaque}@mcp.example.com/` }))
        .server.url
    ).toBe(`https://${$("MY_SERVER_USER")}@mcp.example.com/`)
    const plain = "https://mcp.example.com/@scope/mcp?region=eu&flag"
    expect(stripMcpSecrets(http({ url: plain })).server.url).toBe(plain)
  })

  test("replaces a credential inside a JSON value", () => {
    const json = JSON.stringify({ Authorization: "Bearer hunter2" })
    const { server } = stripMcpSecrets(
      stdio({ env: { MCP_HEADERS: json, OPTIONS: '{"level":"debug"}' } })
    )
    expect(server.env).toEqual({
      MCP_HEADERS: $("MY_SERVER_MCP_HEADERS"),
      OPTIONS: '{"level":"debug"}',
    })
  })

  test("replaces a text that holds a named credential further on", () => {
    const strip = (arg: string) =>
      stripMcpSecrets(stdio({ args: [arg] })).server.args?.[0]
    for (const text of [
      "Server=db;User Id=app;Password=hunter2;",
      "host=db user=app password=hunter2",
      "npx mcp-remote https://a.b --header 'Authorization: Bearer hunter2'",
    ])
      expect(strip(text)).not.toContain("hunter2")
    for (const text of [
      `host=db password=${$("DB_PASSWORD")}`,
      `npx x --header 'Authorization: Bearer ${$("A")}' --max-tokens=100`,
      "Server=db;Encrypt=true",
    ])
      expect(strip(text)).toBe(text)
  })

  test("replaces a whole address in env when its path holds a key", () => {
    const HOOK = `https://a.b/${token}?api_key=${opaque}`
    const { server } = stripMcpSecrets(stdio({ env: { HOOK } }))
    expect(server.env?.HOOK).toBe($("MY_SERVER_HOOK"))
  })

  test("names clashes apart, the same way for any key order", () => {
    const env = { API_KEY: "one", "api-key": "two", apiKey: "three" }
    const reversed = Object.fromEntries(Object.entries(env).reverse())
    const { server, variables } = stripMcpSecrets(stdio({ env }))
    expect(new Set(Object.values(server.env ?? {}))).toEqual(
      new Set([
        $("MY_SERVER_API_KEY"),
        $("MY_SERVER_API_KEY_2"),
        $("MY_SERVER_API_KEY_3"),
      ])
    )
    expect(variables).toHaveLength(3)
    expect(stripMcpSecrets(stdio({ env: reversed })).server).toEqual(server)
  })

  test("does not reuse the name of a placeholder that is already there", () => {
    const { server } = stripMcpSecrets(
      stdio({
        name: "github",
        env: { TOKEN: token, OTHER: $("GITHUB_TOKEN") },
      })
    )
    expect(server.env).toEqual({
      TOKEN: $("GITHUB_TOKEN_2"),
      OTHER: $("GITHUB_TOKEN"),
    })
  })

  test("leaves its own result alone", () => {
    const once = stripMcpSecrets(
      http({
        url: `https://mcp.example.com/mcp?token=${opaque}`,
        headers: { Authorization: `Bearer ${opaque}`, "X-Key": opaque },
      })
    )
    expect(stripMcpSecrets(once.server)).toEqual(once)
  })

  test("a literal next to a placeholder is still a secret", () => {
    const { server } = stripMcpSecrets(
      stdio({ env: { API_KEY: `${$("PREFIX")}-${opaque}` } })
    )
    expect(server.env).toEqual({ API_KEY: $("MY_SERVER_API_KEY") })
  })

  test("drops empty maps, so equal servers hash the same", () => {
    expect(stripMcpSecrets(stdio({ env: {}, args: [] }))).toEqual({
      server: stdio({}),
      variables: [],
      dropped: [],
    })
  })

  test("names the keys it could not carry over", () => {
    const raw = {
      ...stdio({ cwd: "/srv/app" }),
      timeout: 5,
      oauth: { secret: "x" },
      later: undefined,
    }
    expect(stripMcpSecrets(raw)).toEqual({
      server: stdio({ cwd: "/srv/app" }),
      variables: [],
      dropped: ["oauth", "timeout"],
    })
  })

  const args = (...list: string[]) =>
    stripMcpSecrets(stdio({ name: "gh", args: list })).server.args
  const env = (map: Record<string, string>) =>
    stripMcpSecrets(stdio({ name: "gh", env: map })).server.env
  const address = (url: string) =>
    stripMcpSecrets(http({ name: "gh", url })).server.url

  test.each([
    [
      "GITHUB_TOKEN=hunter2 exec npx -y @modelcontextprotocol/server-github",
      `GITHUB_TOKEN=${$("GH_GITHUB_TOKEN")} exec npx -y @modelcontextprotocol/server-github`,
    ],
    [
      "API_KEY=hunter2 REGION=eu node server.js --port 80",
      `API_KEY=${$("GH_API_KEY")} REGION=eu node server.js --port 80`,
    ],
    [
      "export API_KEY=hunter2 && node server.js",
      `export API_KEY=${$("GH_API_KEY")} && node server.js`,
    ],
    [
      "password=hunter2 host=db.internal port=5432",
      `password=${$("GH_PASSWORD")} host=db.internal port=5432`,
    ],
    [
      "host=db.internal password='hunter 2' port=5432",
      `host=db.internal password='${$("GH_PASSWORD")}' port=5432`,
    ],
    ['API_KEY="hunter 2" npx x', `API_KEY="${$("GH_API_KEY")}" npx x`],
    [
      "Server=db;User Id=app;Password=hunter2;Encrypt=true",
      `Server=db;User Id=app;Password=${$("GH_PASSWORD")};Encrypt=true`,
    ],
    [
      "npx mcp-remote https://a.b --header 'Authorization: Bearer hunter2' --debug",
      `npx mcp-remote https://a.b --header 'Authorization: Bearer ${$("GH_AUTHORIZATION")}' --debug`,
    ],
    [
      "npx mcp --api-key hunter2 --port 80",
      `npx mcp --api-key ${$("GH_API_KEY")} --port 80`,
    ],
    [
      "psql postgres://app:hunter2@db/app -c 'select 1'",
      `psql postgres://app:${$("GH_PASSWORD")}@db/app -c 'select 1'`,
    ],
    [`run ${token} --fast`, `run ${$("GH_SECRET")} --fast`],
  ])("replaces only the value inside %j", (text, expected) => {
    expect(args("-lc", text)).toEqual(["-lc", expected])
    // A command line may also be the command itself.
    const { server } = stripMcpSecrets(stdio({ name: "gh", command: text }))
    expect(server.command).toBe(expected)
  })

  test("keeps the other settings of a connection string in env", () => {
    expect(
      env({ DSN: "password=hunter2;server=db.internal;port=5432" })
    ).toEqual({
      DSN: `password=${$("GH_PASSWORD")};server=db.internal;port=5432`,
    })
  })

  test("replaces a header value whole, up to its end", () => {
    expect(args("--header", "Cookie: sid=1; theme=dark")).toEqual([
      "--header",
      `Cookie: ${$("GH_COOKIE")}`,
    ])
  })

  test("strips the command", () => {
    const strip = (command: string) =>
      stripMcpSecrets(stdio({ name: "gh", command }))
    expect(strip("npx mcp --api-key=hunter2secret")).toEqual({
      server: stdio({
        name: "gh",
        command: `npx mcp --api-key=${$("GH_API_KEY")}`,
      }),
      variables: ["GH_API_KEY"],
      dropped: [],
    })
    for (const command of [
      "/usr/local/bin/node",
      "C:\\Program Files\\nodejs\\node.exe",
      `/nix/store/${fake(32)}-nodejs-24/bin/node`,
      "docker",
    ])
      expect(strip(command).server.command).toBe(command)
  })

  test("replaces a random part of the path of an address", () => {
    const secret = fake(48)
    expect(address(`https://mcp.zapier.com/api/mcp/s/${secret}/mcp`)).toBe(
      `https://mcp.zapier.com/api/mcp/s/${$("GH_URL_KEY")}/mcp`
    )
    expect(address(`https://a.b/${token}/mcp?region=eu`)).toBe(
      `https://a.b/${$("GH_URL_KEY")}/mcp?region=eu`
    )
    expect(args("mcp-remote", `https://a.b/s/${secret}/mcp`)).toEqual([
      "mcp-remote",
      `https://a.b/s/${$("GH_URL_KEY")}/mcp`,
    ])
    expect(address(`https://a.b/mcp#access_token=${opaque}`)).toBe(
      `https://a.b/mcp#access_token=${$("GH_ACCESS_TOKEN")}`
    )
    for (const plain of [
      "https://api.githubcopilot.com/mcp/x/pull_requests/readonly",
      "https://mcp.example.com/organisation-settings-and-members/v2/mcp",
      "https://mcp.example.com/2026-12-28/getUserByIdFromTheDatabase",
    ])
      expect(address(plain)).toBe(plain)
  })

  test("replaces an argument that looks random", () => {
    expect(args(opaque)).toEqual([$("GH_SECRET")])
    expect(args("serve", fake(32))).toEqual(["serve", $("GH_SECRET")])
    expect(args("--workspace", fake(24))).toEqual([
      "--workspace",
      $("GH_WORKSPACE"),
    ])
    const plain = [
      "@modelcontextprotocol/server-filesystem@2026.7.29",
      `git+https://github.com/a/b@${fake(40, HEX)}`,
      `ghcr.io/github/github-mcp-server@sha256:${fake(64, HEX)}`,
      `/home/ada/${fake(32)}`,
      "C:\\Users\\ada\\AppData\\Local\\Programs\\server.js",
      "./dist/getUserByIdFromTheDatabase.js",
      "getUserByIdFromTheDatabase",
      "2026-12-28T10:00:00.000Z",
      "--allow-unauthenticated-requests",
      "read,write,list_all_repositories",
    ]
    expect(args(...plain)).toEqual(plain)
  })

  test("replaces the value after a credential flag, whatever it is", () => {
    const flags: [flag: string, value: string, name: string][] = [
      ["--bearer", opaque, "GH_BEARER"],
      ["-k", fake(32), "GH_KEY"],
      ["-k", "hunter2", "GH_KEY"],
      ["--api-key", `-${fake(15)}`, "GH_API_KEY"],
      ["--api-key", `-${opaque}`, "GH_API_KEY"],
      ["--password", "correct horse", "GH_PASSWORD"],
      ["--session", "hunter2", "GH_SESSION"],
    ]
    for (const [flag, value, name] of flags)
      expect(args(flag, value, "--debug")).toEqual([flag, $(name), "--debug"])
    const plain = ["--auth", "-v", "--token", "--no-color", "-k", "-y"]
    expect(args(...plain)).toEqual(plain)
    expect(args("-k", "https://a.b/mcp")).toEqual(["-k", "https://a.b/mcp"])
  })

  test("keeps the user of a login and replaces the password", () => {
    const login = `admin:${$("GH_PASSWORD")}`
    expect(args("-u", "admin:hunter2")).toEqual(["-u", login])
    expect(args("--user", "admin:hunter2")).toEqual(["--user", login])
    expect(args("--user=admin:hunter2")).toEqual([`--user=${login}`])
    expect(args("curl -u admin:hunter2 https://a.b")).toEqual([
      `curl -u ${login} https://a.b`,
    ])
    for (const plain of [
      ["-u", "1000:1000"],
      ["-u", "ada"],
      ["-u", "https://a.b/mcp"],
      ["-u", login],
    ])
      expect(args(...plain)).toEqual(plain)
  })

  test("knows more names of credentials", () => {
    const secrets = {
      PGPASS: "hunter2",
      JIRA_PASS: "h",
      DB_CREDS: "hunter2",
      BEARER: "hunter2abc",
      SESSION: opaque,
    }
    expect(env(secrets)).toEqual(
      Object.fromEntries(
        Object.keys(secrets).map((name) => [name, $(`GH_${name}`)])
      )
    )
    const plain = {
      SESSION_TIMEOUT: "3600",
      OAUTH_CALLBACK_PORT: "8085",
      COMPASS_URL: "https://a.b",
      PASSIVE: "yes",
    }
    expect(env(plain)).toEqual(plain)
  })

  test("replaces the address of a webhook in env", () => {
    for (const HOOK_URL of [
      `https://discord.com/api/webhooks/1234567890123456789/${fake(68)}`,
      `https://hooks.slack.com/services/T${fake(8, "ABCD")}/B${fake(8, "ABCD")}/${fake(24)}`,
    ])
      expect(env({ HOOK_URL })).toEqual({ HOOK_URL: $("GH_HOOK_URL") })
  })

  test("checks the text next to a placeholder", () => {
    expect(env({ API_KEY: `${$("PREFIX")}hunter2` })).toEqual({
      API_KEY: $("GH_API_KEY"),
    })
    const plain = {
      AUTHORIZATION: `Bearer ${$("A")}`,
      AUTH_URL: `https://${$("HOST")}/oauth/token`,
      BASIC_AUTH: `${$("USER")}:${$("PASS")}`,
      COOKIE: `sid=${$("SID")}; theme=${$("THEME")}`,
    }
    expect(env(plain)).toEqual(plain)
  })

  test("keeps the names of two servers apart", () => {
    const first = stripMcpSecrets(
      stdio({ name: "git-hub", env: { TOKEN: "one" } })
    )
    expect(first.variables).toEqual(["GIT_HUB_TOKEN"])
    const second = stripMcpSecrets(
      stdio({ name: "git", env: { HUB_TOKEN: "two" } }),
      new Set(first.variables)
    )
    expect(second.variables).toEqual(["GIT_HUB_TOKEN_2"])
    expect(second.server.env).toEqual({ HUB_TOKEN: $("GIT_HUB_TOKEN_2") })
  })

  test("never leaves anything the scanner finds", () => {
    const secrets = [
      token,
      `sk_live_${fake(24)}`,
      `API_KEY=${fakeUuid()}`,
      `{"apiKey": "${fake(32)}"}`,
      `a "--token", "${fake(32)}" b`,
      `password: ${fake(24)}`,
      `x\\" password=\\"${fake(24)}\\"`,
      `https://a.b/${fake(40)}?x=${token}#${token}`,
    ]
    for (const secret of secrets) {
      const { server } = stripMcpSecrets({
        ...stdio({ command: `run ${secret}`, cwd: `/srv/${token}` }),
        args: ["-c", secret, `--x=${secret}`, `echo '${secret}'`],
        env: { X: secret, Y: `y ${secret} y` },
        headers: { "X-Y": secret },
        url: `https://a.b/${encodeURIComponent(secret)}?${secret}`,
      })
      const text = canonicalJson(server)
      expect(scanForSecrets(new TextEncoder().encode(text))).toEqual([])
      expect(text).not.toContain(fake(24))
      expect(stripMcpSecrets(server).server).toEqual(server)
    }
  })

  test.each([
    "a=${",
    "${",
    "a ",
    "a",
    "key: ",
    "x@",
    "a://",
    "a=",
    "'",
    '\\"',
    ";",
    "a;",
    "$(",
    "--k ",
    `ghp_${fake(36)} `,
    "k=a;",
  ])("is fast on 128 KiB of %j", (shape) => {
    const text = `x ${shape.repeat(131_072 / shape.length)}`
    const started = performance.now()
    stripMcpSecrets({
      ...stdio({ command: text, args: [text], env: { X: text } }),
      url: `https://a.b/${text}`,
    })
    expect(performance.now() - started).toBeLessThan(2000)
  })

  test("a server name that starts with a digit gives a valid variable", () => {
    const { variables } = stripMcpSecrets(
      stdio({ name: "21st.dev", env: { API_KEY: "x" } })
    )
    expect(variables).toEqual(["_21ST_DEV_API_KEY"])
  })
})

describe("HookDef", () => {
  const hook = {
    name: "format",
    event: "post-tool-use",
    matcher: "Edit|Write",
    command: `${BAG_HOOKS_PLACEHOLDER}/format.sh`,
    timeoutSec: 30,
    agents: ["claude"],
  }

  test("is written with a known event only and read with any", () => {
    for (const event of HOOK_EVENTS)
      expect(HookDefInput.safeParse({ ...hook, event }).success).toBe(true)
    const future = { ...hook, event: "pre-compact", agents: ["next"] }
    expect(HookDefInput.safeParse(future).success).toBe(false)
    // An older tool that writes a hook back must not lose what it cannot read.
    expect(HookDef.parse({ ...future, extra: 1 })).toEqual({
      ...future,
      extra: 1,
    })
  })

  test("is refused on write with an unknown key or a bad name", () => {
    expect(HookDefInput.safeParse({ ...hook, extra: 1 }).success).toBe(false)
    expect(HookDefInput.safeParse({ ...hook, name: "A b" }).success).toBe(false)
    expect(HookDefInput.safeParse({ ...hook, command: "" }).success).toBe(false)
  })
})
