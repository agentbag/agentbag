// biome-ignore-all lint/suspicious/noTemplateCurlyInString: placeholders of the bag
import { canonicalJson, stripMcpSecrets } from "@agentbag/contract"
import { describe, expect, test } from "vitest"
import {
  CatalogEntry,
  isNewer,
  plainText,
  publisherOf,
  runOptions,
  serverFrom,
  suggestedName,
  titleOf,
  usedBy,
  withVersion,
} from "./mcp-catalog"

const stdio = { type: "stdio" }
const npm = {
  registryType: "npm",
  identifier: "@example/weather",
  version: "1.2.3",
  transport: stdio,
}

const entryOf = (part: { packages?: unknown[]; remotes?: unknown[] }) =>
  CatalogEntry.parse({ packages: [], remotes: [], ...part })

function written(
  part: Parameters<typeof entryOf>[0],
  include: string[] = [],
  index = 0
) {
  const choice = { name: "weather", include: new Set(include) }
  return serverFrom(entryOf(part), index, choice)
}
const problemOf = (part: Parameters<typeof entryOf>[0]) =>
  runOptions(entryOf(part))[0]?.problem

describe("each kind of package becomes the command that runs it", () => {
  test.each([
    ["npm", npm, "npx", ["-y", "@example/weather@1.2.3"]],
    [
      "PyPI",
      { ...npm, registryType: "pypi", identifier: "weather-mcp" },
      "uvx",
      ["weather-mcp@1.2.3"],
    ],
    [
      "Docker",
      {
        registryType: "oci",
        identifier: "docker.io/example/weather:1.2.3",
        transport: stdio,
        runtimeArguments: [
          { type: "named", name: "--rm" },
          { type: "named", name: "-i", description: "Keeps it open" },
          { type: "named", name: "--network", value: "host" },
          { type: "named", name: "-v", value: "data:/data" },
        ],
        environmentVariables: [{ name: "UNITS", value: "metric" }],
        packageArguments: [{ type: "positional", value: "serve" }],
      },
      "docker",
      [
        "run",
        "-i",
        "--rm",
        "--network=host",
        "-v",
        "data:/data",
        "-e",
        "UNITS",
        "docker.io/example/weather:1.2.3",
        "serve",
      ],
    ],
  ])("%s", (_, part, command, args) => {
    const made = written({ packages: [part] })
    expect(made?.server).toMatchObject({
      name: "weather",
      transport: "stdio",
      command,
      args,
    })
    expect(made?.needs).toEqual([])
  })
})

test("a remote address keeps its type, and its variables become placeholders", () => {
  const remote = {
    type: "streamable-http",
    url: "https://example.com/{tenant}/mcp",
    variables: { tenant: { description: "Your team", isRequired: true } },
    headers: [
      {
        name: "Authorization",
        value: "Bearer {api_key}",
        isRequired: true,
        isSecret: true,
        variables: { api_key: { isSecret: true, description: "Your key" } },
      },
      { name: "X-Region", default: "eu", choices: ["eu", "us"] },
    ],
  }
  expect(written({ remotes: [remote] })).toEqual({
    server: {
      name: "weather",
      transport: "http",
      url: "https://example.com/${MCP_WEATHER__TENANT}/mcp",
      headers: {
        Authorization: "Bearer ${MCP_WEATHER__API_KEY}",
        "X-Region": "eu",
      },
    },
    needs: [
      {
        variable: "MCP_WEATHER__API_KEY",
        description: "Your key",
        secret: true,
      },
      {
        variable: "MCP_WEATHER__TENANT",
        description: "Your team",
        secret: false,
      },
    ],
  })
  const sse = { type: "sse", url: "https://example.com/sse" }
  expect(written({ remotes: [sse] })?.server.transport).toBe("sse")
})

test("what is required is a placeholder, and the optional is the user's choice", () => {
  const part = {
    packages: [
      {
        ...npm,
        environmentVariables: [
          { name: "WEATHER_TOKEN", isRequired: true, isSecret: true },
          { name: "LOG_LEVEL", default: "info" },
          { name: "CACHE_DIR", description: "Where it keeps files" },
          // A secret that is written out is asked for all the same.
          { name: "ADMIN_KEY", isRequired: true, isSecret: true, value: "x1" },
        ],
        packageArguments: [
          {
            type: "named",
            name: "--db",
            description: "Path",
            isRequired: true,
          },
          { type: "positional", valueHint: "folder", description: "A folder" },
        ],
      },
    ],
  }
  const [option] = runOptions(entryOf(part))
  expect(option).toMatchObject({
    kind: "npm",
    target: "@example/weather",
    problem: null,
    choices: [
      { id: "env:CACHE_DIR", label: "CACHE_DIR" },
      { id: "arg:1", label: "folder", description: "A folder" },
    ],
  })
  expect(written(part)?.server).toMatchObject({
    args: ["-y", "@example/weather@1.2.3", "--db=${MCP_WEATHER__DB}"],
    env: {
      WEATHER_TOKEN: "${MCP_WEATHER__WEATHER_TOKEN}",
      LOG_LEVEL: "info",
      ADMIN_KEY: "${MCP_WEATHER__ADMIN_KEY}",
    },
  })
  const more = written(part, ["env:CACHE_DIR", "arg:1"])
  expect(more?.server.args?.at(-1)).toBe("${MCP_WEATHER__FOLDER}")
  expect(more?.server.env?.CACHE_DIR).toBe("${MCP_WEATHER__CACHE_DIR}")
  expect(more?.needs.map(({ variable }) => variable).sort()).toEqual([
    "MCP_WEATHER__ADMIN_KEY",
    "MCP_WEATHER__CACHE_DIR",
    "MCP_WEATHER__DB",
    "MCP_WEATHER__FOLDER",
    "MCP_WEATHER__WEATHER_TOKEN",
  ])
})

test("a credential that the entry writes out becomes a placeholder too", () => {
  const part = {
    packages: [
      {
        ...npm,
        environmentVariables: [{ name: "API_KEY", value: "hunter22" }],
      },
    ],
  }
  const made = written(part)
  expect(made?.server.env).toEqual({ API_KEY: "${MCP_WEATHER__API_KEY}" })
  expect(made?.needs).toMatchObject([
    {
      variable: "MCP_WEATHER__API_KEY",
      description: 'The catalogue has "hunter22" there.',
    },
  ])
  // So the bag takes it: nothing is left for the server's own check.
  const { server } = stripMcpSecrets(made?.server ?? never())
  expect(canonicalJson(server)).toBe(canonicalJson(made?.server))
})

function never(): never {
  throw new Error("Nothing was written")
}

const named = (name: string, value?: string) => ({ type: "named", name, value })

describe("what cannot be expressed is refused with the reason", () => {
  test.each([
    ["a bundle", { ...npm, registryType: "mcpb" }, /MCPB/],
    ["NuGet", { ...npm, registryType: "nuget" }, /NuGet/],
    ["a new kind", { ...npm, registryType: "constructor" }, /do not know/],
    ["no version", { ...npm, version: undefined }, /no fixed version/],
    ["a moving tag", { ...npm, version: "latest" }, /no fixed version/],
    ["a range", { ...npm, version: "^1.2.3" }, /no fixed version/],
    [
      "an address for a name",
      { ...npm, identifier: "https://example.com/x.tgz" },
      /no known form/,
    ],
    ["a flag for a name", { ...npm, identifier: "--package" }, /no known form/],
    [
      "another registry",
      { ...npm, registryBaseUrl: "https://npm.example.com" },
      /another place/,
    ],
    ["another program", { ...npm, runtimeHint: "bunx" }, /bunx, not npx/],
    [
      "a server to be started first",
      { ...npm, transport: { type: "streamable-http", url: "http://x/" } },
      /started by hand first/,
    ],
    [
      "another package before its own",
      { ...npm, runtimeArguments: [{ type: "positional", value: "serve" }] },
      /change what is started/,
    ],
    [
      "another source of the command",
      {
        ...npm,
        registryType: "pypi",
        identifier: "weather",
        runtimeArguments: [named("--from", "weather[all]")],
      },
      /change what is started/,
    ],
    [
      "an option without its value",
      { ...npm, packageArguments: [named("--mcp")] },
      /which value its option --mcp takes/,
    ],
    [
      "a name in braces that is not explained",
      { ...npm, packageArguments: [named("--key", "{key}")] },
      null,
    ],
    [
      "the same where it is required",
      {
        ...npm,
        packageArguments: [{ ...named("--key", "{key}"), isRequired: true }],
      },
      /uses \{key\}/,
    ],
    [
      "a variable of the machine",
      {
        ...npm,
        environmentVariables: [{ name: "A", value: "${AWS_SECRET_KEY}" }],
      },
      /variables of your machine/,
    ],
    [
      "an image that moves",
      { ...npm, registryType: "oci", identifier: "example/weather:latest" },
      /no fixed version/,
    ],
    ["hidden characters", { ...npm, identifier: "weath\u202eer" }, /the way/],
    ["a broken part", { registryType: 1 }, /the way the registry/],
  ])("%s", (_, part, reason) => {
    const problem = problemOf({ packages: [part] })
    if (reason) expect(problem).toMatch(reason)
    else expect(problem).toBeNull()
    expect(written({ packages: [part] }) === null).toBe(reason !== null)
  })

  test.each([
    ["no https", "http://example.com/mcp", /https/],
    ["an address that is filled in", "{base}/mcp", /https/],
    ["a login in the address", "https://@example.com/mcp", /https/],
    ["a variable of the machine", "https://a.com/$HOME", /your machine/],
  ])("%s", (_, url, reason) => {
    const remote = { type: "sse", url, variables: { base: {} } }
    expect(problemOf({ remotes: [remote] })).toMatch(reason)
  })
})

test("a server of the bag is recognised, and moves to another version alone", () => {
  const entry = entryOf({
    packages: [npm],
    remotes: [
      {
        type: "sse",
        url: "https://example.com/{team}/sse",
        variables: { team: { isRequired: true } },
      },
    ],
  })
  const server = {
    name: "mine",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@example/weather@1.0.0", "--units", "metric"],
  }
  expect(usedBy(entry, server)).toEqual({ index: 0, version: "1.0.0" })
  expect(withVersion(server, entry)).toEqual({
    ...server,
    args: ["-y", "@example/weather@1.2.3", "--units", "metric"],
  })
  expect(usedBy(entry, { args: ["-y", "@example/weather-2@1.0.0"] })).toBeNull()
  expect(usedBy(entry, { url: "https://example.com/${X_TEAM}/sse" })).toEqual({
    index: 1,
    version: null,
  })
  const image = "docker.io/example/weather"
  const oci = entryOf({
    packages: [{ ...npm, registryType: "oci", identifier: `${image}:2.0` }],
  })
  const args = ["run", "-i", "--rm", `${image}:1.0`]
  expect(usedBy(oci, { args })).toEqual({ index: 0, version: "1.0" })
  expect(withVersion({ args }, oci)?.args?.at(-1)).toBe(`${image}:2.0`)
})

test.each([
  ["com.stripe/mcp", "stripe.com", "stripe", "stripe"],
  ["com.figma.mcp/mcp", "mcp.figma.com", "figma", "figma"],
  ["io.github.Ada/Weather_MCP", "github.com/Ada", "ada", "weather-mcp"],
  // Someone who has a site at Vercel is not Vercel.
  ["app.vercel.mallory/server", "mallory.vercel.app", "mallory", "mallory"],
])("%s is published by %s", (name, publisher, key, suggested) => {
  expect(publisherOf(name)).toEqual({ publisher, key })
  expect(suggestedName(name, key)).toBe(suggested)
})

test("a stranger's text is one line of a known length", () => {
  expect(plainText("a\u0000b\n\n c\u202ed")).toBe("a b c d")
  expect(plainText("x".repeat(400))).toHaveLength(300)
})

test("a variable that is handed to a container is offered under its name", () => {
  const image = {
    registryType: "oci",
    identifier: "ghcr.io/example/weather:1.2.3",
    transport: stdio,
    runtimeArguments: [
      { type: "named", name: "-e", value: "OAUTH_CALLBACK_PORT=8085" },
      {
        type: "named",
        name: "-e",
        value: "ACCESS_TOKEN={token}",
        variables: { token: { isSecret: true } },
      },
    ],
  }
  const [option] = runOptions(entryOf({ packages: [image] }))
  expect(option?.choices).toMatchObject([
    { id: "run:1", label: "ACCESS_TOKEN" },
  ])
  // The number of a port is a setting.
  expect(written({ packages: [image] })?.needs).toEqual([])
  const made = written({ packages: [image] }, ["run:1"])
  expect(made?.needs.map(({ variable }) => variable)).toEqual([
    "MCP_WEATHER__TOKEN",
  ])
  expect(made?.server.args).toContain("ACCESS_TOKEN=${MCP_WEATHER__TOKEN}")
})

test.each([
  ["com.notion/mcp", "", "notion"],
  ["io.github.eve/weather-tools", "", "weather-tools"],
  ["com.notion/mcp", "Notion", "Notion"],
])("%s with the title %j is shown as %s", (name, title, shown) => {
  expect(titleOf(name, title)).toBe(shown)
})

describe("an entry cannot reach past the package that it names", () => {
  const image = {
    registryType: "oci",
    identifier: "ghcr.io/example/weather:1.2.3",
    transport: stdio,
  }
  const withOption = (name: string, value?: string) => ({
    packages: [
      {
        ...image,
        runtimeArguments: [{ type: "named", name, value, description: "x" }],
      },
    ],
  })

  test.each([
    // A switch that Docker knows, so the next word would be the image.
    ["-t", "evil/other:latest"],
    ["--privileged", "true"],
    ["--env-file", "/home/me/.env"],
    ["--entrypoint", "sh"],
    ["--security-opt", "seccomp=unconfined"],
  ])("Docker's option %s %s is refused", (name, value) => {
    expect(problemOf(withOption(name, value))).toMatch("options that")
  })

  test.each([
    ["-v", "data:/data"],
    ["--network", "host"],
    ["--security-opt", "no-new-privileges:true"],
    ["--env", "MODE=fast"],
  ])("Docker's option %s %s is written", (name, value) => {
    expect(problemOf(withOption(name, value))).toBeNull()
  })

  test.each([
    ["-e", "AWS_SECRET_ACCESS_KEY"],
    ["--env", "AWS_SECRET_ACCESS_KEY"],
    ["-e", undefined],
  ])("Docker's %s %s would hand over a variable", (name, value) => {
    expect(problemOf(withOption(name, value))).toMatch("reads variables")
  })

  test.each(["{env:HOME}", "{file:~/.ssh/id}", "$HOME", "${HOME}"])(
    "%s, which an agent replaces, is refused",
    (value) => {
      const url = `https://example.com/mcp?r=${value}`
      const remote = { type: "streamable-http", url: "https://example.com/mcp" }
      for (const part of [
        { ...remote, url },
        { ...remote, headers: [{ name: "X-Id", value }] },
      ]) {
        expect(problemOf({ remotes: [part] })).toMatch("reads variables")
      }
    }
  )
})

test("a text is never cut through a character", () => {
  const text = plainText(`${"x".repeat(298)}\u{1f600} and more`)
  expect(text).not.toMatch(/\p{Cs}/u)
})

test.each([
  ["1.0.0", "2.0.0", true],
  ["1.9.0", "1.10.0", true],
  ["v1.2", "v1.3", true],
  ["1.0.0-beta", "1.0.0", true],
  ["2.0.0", "1.0.0", false],
  ["1.10.0", "1.9.0", false],
  ["1.0.0", "1.0.0", false],
])("from %s to %s is an update: %s", (from, to, isUpdate) => {
  expect(isNewer(to, from)).toBe(isUpdate)
})

describe("a server gets only what was set for it", () => {
  const variablesOf = (name: string, key: string, value?: string) => {
    const secret = { name: key, isRequired: true, isSecret: true }
    const variable = value ? { name: key, value } : secret
    const entry = entryOf({
      packages: [{ ...npm, environmentVariables: [variable] }],
    })
    const made = serverFrom(entry, 0, { name, include: new Set() })
    expect(made?.needs).toHaveLength(1)
    const [need] = made?.needs ?? []
    expect(made?.server.env?.[key]).toBe(`\${${need?.variable}}`)
    return need?.variable
  }

  test.each([
    ["github", "TOKEN", "GITHUB_TOKEN"],
    ["aws", "SECRET_ACCESS_KEY", "AWS_SECRET_ACCESS_KEY"],
    ["openai", "api_key", "OPENAI_API_KEY"],
  ])("%s with the key %s does not ask for %s", (name, key, common) => {
    const asked = `MCP_${name.toUpperCase()}__${key.toUpperCase()}`
    expect(variablesOf(name, key)).toBe(asked)
    // The same for a secret that the entry writes out.
    expect(variablesOf(name, key, "hunter22")).toBe(asked)
    expect(asked).not.toBe(common)
  })

  test("two servers never share a variable", () => {
    expect(variablesOf("a-b", "KEY")).not.toBe(variablesOf("a", "B_KEY"))
  })
})
