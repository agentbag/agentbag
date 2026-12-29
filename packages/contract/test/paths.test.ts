import { describe, expect, test } from "vitest"
import {
  findPathCollisions,
  ItemName,
  isIgnoredPath,
  isSafePath,
  MAX_PATH_LENGTH,
  parseBagPath,
  projectKey,
  SafePath,
} from "../src/index.ts"

const LAYOUT: [string, ReturnType<typeof parseBagPath>][] = [
  [
    "skills/code-review/SKILL.md",
    { kind: "skill", name: "code-review", rest: "SKILL.md" },
  ],
  [
    "skills/code-review/references/a b/Übersicht.md",
    { kind: "skill", name: "code-review", rest: "references/a b/Übersicht.md" },
  ],
  [
    "instructions/shared.md",
    { kind: "instructions", name: "shared", rest: "" },
  ],
  [
    "instructions/claude.md",
    { kind: "instructions", name: "claude", rest: "" },
  ],
  [
    "instructions/packs/design.md",
    { kind: "pack-instructions", name: "design", rest: "" },
  ],
  ["mcp/github.json", { kind: "mcp", name: "github", rest: "" }],
  [
    "plugins/formatter-0a1b2c3d.json",
    { kind: "plugin", name: "formatter-0a1b2c3d", rest: "" },
  ],
  ["hooks/format.json", { kind: "hook", name: "format", rest: "" }],
  [
    "hooks/scripts/lib/format.sh",
    { kind: "hook-script", name: "scripts", rest: "lib/format.sh" },
  ],
  [
    "memory/github-com-a-b-0123456789abcdef/MEMORY.md",
    {
      kind: "memory",
      name: "github-com-a-b-0123456789abcdef",
      rest: "MEMORY.md",
    },
  ],
]

describe("paths of the bag layout", () => {
  test.each(LAYOUT)("%s is safe and parsed", (path, parsed) => {
    expect(isSafePath(path)).toBe(true)
    expect(parseBagPath(path)).toEqual(parsed)
  })

  test.each([
    "agents/reviewer.md",
    "README.md",
    "constructor",
    "Skills/a/SKILL.md",
  ])("%s is safe under an unknown root, and never an error", (path) => {
    expect(isSafePath(path)).toBe(true)
    expect(SafePath.safeParse(path).success).toBe(true)
    expect(parseBagPath(path)).toBeNull()
  })

  test.each([
    "skills/code-review",
    "skills/Bad_Name/SKILL.md",
    "instructions/a/b.md",
    "mcp/github.toml",
    "mcp/a/b.json",
    "hooks/scripts",
    "../skills/a/SKILL.md",
  ])("%s is not an item of the layout", (path) => {
    expect(parseBagPath(path)).toBeNull()
  })
})

describe("isSafePath refuses", () => {
  test.each([
    ["an empty path", ""],
    ["a parent folder", "../x"],
    ["a parent folder inside", "skills/a/../../x"],
    ["a trailing parent folder", "skills/a/.."],
    ["a current folder", "skills/./a"],
    ["an absolute path", "/etc/passwd"],
    ["an empty segment", "skills//a"],
    ["a trailing slash", "skills/a/"],
    ["a backslash", "skills\\a"],
    ["a UNC path", "\\\\host\\share"],
    ["a drive", "C:/Windows/x"],
    ["a drive-relative path", "C:x"],
    ["an alternate data stream", "skills/a/SKILL.md:hidden"],
    ["<", "skills/a/<"],
    [">", "skills/a/>"],
    ['"', 'skills/a/"'],
    ["|", "skills/a/|"],
    ["?", "skills/a/?"],
    ["*", "skills/a/*"],
    ["a NUL", "skills/a/\u0000"],
    ["a newline", "skills/a/x\ny"],
    ["a delete character", "skills/a/\u007f"],
    ["a C1 control character", "skills/a/\u0085"],
    ["a trailing dot", "skills/a./x"],
    ["a trailing space", "skills/a/x "],
    ["a reserved name", "skills/a/NUL"],
    ["a reserved name with an extension", "skills/a/con.txt"],
    ["a reserved name with two extensions", "skills/a/aux.tar.gz"],
    ["a reserved name and a space", "skills/a/com1 .txt"],
    ["a reserved name as a folder", "lpt9/a"],
    ["a reserved superscript name", "skills/a/COM¹"],
    ["text that is not NFC", "skills/a/u\u0308.md"],
    ["half of a surrogate pair", "skills/a/\ud800.md"],
    ["a path that is too long", `skills/${"x/".repeat(MAX_PATH_LENGTH / 2)}x`],
    ["a name of more than 255 letters", `skills/a/${"x".repeat(256)}`],
    ["a folder of more than 255 letters", `skills/${"x".repeat(256)}/a`],
    ["a name of more than 255 bytes", `skills/a/${"é".repeat(128)}`],
    ["a Windows short name", "skills/a/GIT~1/config"],
    ["a Windows short name in lower case", "skills/a/git~1"],
    ["a Windows short name of a file", "skills/a/PROGRA~1.TXT"],
    ["a Windows short name with a high number", "skills/a/PROG~12.M"],
  ])("%s", (_, path) => {
    expect(isSafePath(path)).toBe(false)
    expect(SafePath.safeParse(path).success).toBe(false)
  })

  test("but accepts the longest path and names that only look reserved", () => {
    const longest = `${`${"x".repeat(127)}/`.repeat(3)}${"x".repeat(128)}`
    expect(longest).toHaveLength(MAX_PATH_LENGTH)
    expect(isSafePath(longest)).toBe(true)
    expect(isSafePath(`${longest}x`)).toBe(false)
    expect(isSafePath(`a/${"x".repeat(255)}`)).toBe(true)
    expect(isSafePath(`a/${"é".repeat(127)}x`)).toBe(true)
    expect(isSafePath("skills/a/console.md")).toBe(true)
    expect(isSafePath("skills/a/.hidden")).toBe(true)
    expect(isSafePath("skills/a/..x")).toBe(true)
    for (const name of ["a~", "~1", "notes~1draft", "backups~1", "x~1.json"])
      expect(isSafePath(`skills/a/${name}`)).toBe(true)
  })
})

test("ItemName is lower case words joined by single hyphens, at most 64", () => {
  for (const good of ["a", "a1-b2", "x".repeat(64)])
    expect(ItemName.safeParse(good).success).toBe(true)
  for (const bad of ["", "A", "a_b", "-a", "a-", "a--b", "x".repeat(65), "a\n"])
    expect(ItemName.safeParse(bad).success).toBe(false)
})

test.each([
  ["skills/a/.git/config", true],
  ["skills/a/node_modules/x/index.js", true],
  ["skills/a/.env", true],
  ["skills/a/.env.local", true],
  ["skills/a/.ENV", true],
  ["skills/a/cert.pem", true],
  ["skills/a/id_rsa", true],
  ["skills/a/id_ed25519.pub", true],
  ["skills/a/id_ecdsa_work", true],
  ["skills/a/.DS_Store", true],
  ["skills/a/Thumbs.db", true],
  ["skills/a/SKILL.md", false],
  ["skills/a/.github/workflows/x.yml", false],
  ["skills/a/.gitignore", false],
  ["skills/a/id_mapping.md", false],
  ["skills/a/environment.md", false],
])("isIgnoredPath(%s) is %s", (path, ignored) => {
  expect(isIgnoredPath(path)).toBe(ignored)
})

describe("findPathCollisions", () => {
  test("groups paths that are equal ignoring case", () => {
    expect(
      findPathCollisions([
        "skills/a/README.md",
        "skills/b/x",
        "skills/a/readme.md",
        "skills/a/Readme.md",
        "skills/a/ÉTÉ",
        "skills/a/été",
      ])
    ).toEqual([
      {
        kind: "case",
        paths: [
          "skills/a/README.md",
          "skills/a/readme.md",
          "skills/a/Readme.md",
        ],
      },
      { kind: "case", paths: ["skills/a/ÉTÉ", "skills/a/été"] },
    ])
  })

  test("finds folders that differ only in case", () => {
    expect(
      findPathCollisions([
        "skills/a/Ref/x.md",
        "skills/a/SKILL.md",
        "skills/a/ref/y.md",
      ])
    ).toEqual([
      { kind: "case", paths: ["skills/a/Ref/x.md", "skills/a/ref/y.md"] },
    ])
    // One difference is reported once, not again for the file below it.
    expect(findPathCollisions(["A/b/x", "a/b/x"])).toEqual([
      { kind: "case", paths: ["A/b/x", "a/b/x"] },
    ])
  })

  test("finds a file that is also a folder, in any case", () => {
    expect(findPathCollisions(["skills/a/b", "skills/a/b/c"])).toEqual([
      { kind: "file-and-folder", paths: ["skills/a/b", "skills/a/b/c"] },
    ])
    expect(findPathCollisions(["skills/a/B/c/d", "skills/a/b"])).toEqual([
      { kind: "file-and-folder", paths: ["skills/a/B/c/d", "skills/a/b"] },
    ])
  })

  test("compares as file systems do, the same in every language", () => {
    const collides = (...paths: string[]) =>
      findPathCollisions(paths).length > 0
    expect(collides("a/\u00dcber", "a/u\u0308ber")).toBe(true)
    expect(collides("a/ẞ", "a/ß")).toBe(true)
    expect(collides("a/ΟΔΟΣ", "a/οδοσ")).toBe(true)
    expect(collides("a/FILE", "a/file")).toBe(true)
    expect(collides("a/straße", "a/strasse")).toBe(false)
    expect(collides("a/ı", "a/i")).toBe(false)
  })

  test("is empty for a tree every machine can write", () => {
    const paths = ["a", "a", "b/c", "b/d", "bc", "constructor", "__proto__/x"]
    expect(findPathCollisions(paths)).toEqual([])
    expect(findPathCollisions([])).toEqual([])
  })

  test("names a path once, however often it collides", () => {
    const paths = ["A/b/c", "a/B/c", "a/b", "a/b/C", "x/y", "x/Y"]
    expect(findPathCollisions(paths)).toEqual([
      { kind: "case", paths: ["A/b/c", "a/B/c", "a/b", "a/b/C"] },
      { kind: "case", paths: ["x/y", "x/Y"] },
    ])
  })

  test("is fast on a full bag of deep paths", () => {
    const deep = "a/".repeat(250)
    const paths = Array.from({ length: 4000 }, (_, i) => `${deep}${i}`)
    const started = performance.now()
    expect(findPathCollisions(paths)).toEqual([])
    expect(performance.now() - started).toBeLessThan(2000)
  })
})

describe("projectKey", () => {
  test("is an item name made of the remote and a short hash", async () => {
    const key = await projectKey("https://github.com/Owner/My.Repo.git")
    expect(key).toMatch(/^github-com-owner-my-repo-[0-9a-f]{16}$/)
    expect(ItemName.safeParse(key).success).toBe(true)
  })

  test.each([
    "git@github.com:Owner/My.Repo.git",
    "ssh://git@ssh.github.com:443/Owner/My.Repo.git",
    "git@ssh.github.com:Owner/My.Repo.git",
    "github.com:owner/my.repo",
    "ssh://git@github.com/Owner/My.Repo.git",
    "ssh://git@github.com:22/Owner/My.Repo.git",
    "https://github.com/Owner/My.Repo/",
    "https://user:secret@github.com/Owner/My.Repo.git",
    "git://GitHub.com/owner/my.repo.git",
    "  https://github.com/Owner/My.Repo.git\n",
  ])("%s gives the same key", async (remote) => {
    expect(await projectKey(remote)).toBe(
      await projectKey("https://github.com/Owner/My.Repo.git")
    )
  })

  test.each([
    [
      "GitLab",
      "https://gitlab.com/group/sub/repo.git",
      "git@gitlab.com:group/sub/repo.git",
      "ssh://git@altssh.gitlab.com:443/group/sub/repo.git",
    ],
    [
      "Bitbucket Cloud",
      "https://ada@bitbucket.org/team/repo.git",
      "git@bitbucket.org:team/repo.git",
      "ssh://git@altssh.bitbucket.org:443/team/repo.git",
    ],
    [
      "Bitbucket Server",
      "https://bb.corp.com/scm/proj/repo.git",
      "ssh://git@bb.corp.com:7999/proj/repo.git",
      "https://bb.corp.com:8443/scm/PROJ/repo.git",
    ],
    [
      "a personal Bitbucket Server repository",
      "https://bb.corp.com/scm/~ada/repo.git",
      "ssh://git@bb.corp.com:7999/~ada/repo.git",
    ],
    [
      "Azure DevOps",
      "https://dev.azure.com/org/project/_git/repo",
      "https://org@dev.azure.com/org/project/_git/repo",
      "git@ssh.dev.azure.com:v3/org/project/repo",
      "ssh://git@ssh.dev.azure.com:22/v3/org/project/repo",
      "https://org.visualstudio.com/project/_git/repo",
      "https://org.visualstudio.com/DefaultCollection/project/_git/repo",
      "org@vs-ssh.visualstudio.com:v3/org/project/repo",
    ],
    [
      "an Azure DevOps repository named like its project",
      "https://dev.azure.com/org/repo/_git/repo",
      "https://dev.azure.com/org/_git/repo",
      "https://org.visualstudio.com/_git/repo",
      "git@ssh.dev.azure.com:v3/org/repo/repo",
    ],
  ])("every address of %s gives one key", async (_, ...remotes) => {
    const keys = await Promise.all(remotes.map(projectKey))
    expect(keys[0]).not.toBeNull()
    expect(new Set(keys).size).toBe(1)
  })

  test("a GitLab group named scm is not taken for Bitbucket's prefix", async () => {
    expect(await projectKey("https://gitlab.com/scm/group/repo")).not.toBe(
      await projectKey("https://gitlab.com/group/repo")
    )
  })

  test("never changes for a remote, since it names a folder in bags", async () => {
    // The start of sha256("github.com/owner/repo"), worked out elsewhere.
    expect(await projectKey("https://github.com/owner/repo")).toBe(
      "github-com-owner-repo-620c3a937ce854b7"
    )
  })

  test("tells apart remotes whose slugs are equal", async () => {
    const a = await projectKey("https://github.com/foo-bar/baz")
    const b = await projectKey("https://github.com/foo/bar-baz")
    expect(a).not.toBe(b)
    expect(a?.slice(0, -16)).toBe(b?.slice(0, -16))
  })

  test("stays an item name for a very long or non-latin remote", async () => {
    for (const remote of [
      `https://gitlab.com/${"group/".repeat(20)}repo`,
      "https://例え.jp/テスト/リポ",
    ])
      expect(ItemName.safeParse(await projectKey(remote)).success).toBe(true)
  })

  test.each([
    "",
    "   ",
    "/srv/git/repo.git",
    "../repo",
    "C:\\code\\repo",
    "C:/code/repo",
    "file:///srv/git/repo.git",
    "https://github.com/",
    "https://",
    "not a remote",
  ])("%j has no key", async (remote) => {
    expect(await projectKey(remote)).toBeNull()
  })
})
