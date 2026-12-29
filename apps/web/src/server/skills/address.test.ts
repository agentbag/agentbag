import { expect, test } from "vitest"
import { parseGitHubAddress } from "./address"

const at = (ref: string | null, path: string) => ({
  owner: "ada",
  repo: "tools.kit",
  ref,
  path,
})

test.each([
  ["https://github.com/ada/tools.kit", at(null, "")],
  ["https://github.com/ada/tools.kit/", at(null, "")],
  ["https://github.com/ada/tools.kit.git", at(null, "")],
  ["github.com/ada/tools.kit", at(null, "")],
  ["  https://www.github.com/ada/tools.kit  ", at(null, "")],
  ["https://GitHub.com/ada/tools.kit?tab=readme-ov-file#skills", at(null, "")],
  ["https://github.com/ada/tools.kit/tree/main", at("main", "")],
  [
    "https://github.com/ada/tools.kit/tree/v1.2/skills/tidy",
    at("v1.2", "skills/tidy"),
  ],
  [
    "https://github.com/ada/tools.kit/tree/main/skills/tidy/",
    at("main", "skills/tidy"),
  ],
  [
    "https://github.com/ada/tools.kit/blob/main/skills/tidy/SKILL.md",
    at("main", "skills/tidy"),
  ],
  ["https://github.com/ada/tools.kit/blob/main/SKILL.md", at("main", "")],
  [
    "https://github.com/ada/tools.kit/tree/main/my%20skills/tidy",
    at("main", "my skills/tidy"),
  ],
])("%s is read", (address, expected) => {
  expect(parseGitHubAddress(address)).toEqual(expected)
})

test.each([
  ["nothing", ""],
  ["no address", "tidy my room"],
  ["another host", "https://gitlab.com/ada/tools"],
  ["a host that only starts so", "https://github.com.evil.test/ada/tools"],
  ["a host that only ends so", "https://evilgithub.com/ada/tools"],
  ["another host of GitHub", "https://raw.githubusercontent.com/a/b/main/c"],
  ["a gist", "https://gist.github.com/ada/123"],
  ["a login", "https://ada:secret@github.com/ada/tools"],
  ["another host behind a login", "https://github.com@evil.test/ada/tools"],
  ["a port", "https://github.com:8443/ada/tools"],
  ["no encryption", "http://github.com/ada/tools"],
  ["another protocol", "file:///github.com/ada/tools"],
  ["the SSH form", "git@github.com:ada/tools.git"],
  ["an internal address", "https://127.0.0.1/ada/tools"],
  ["an internal name", "https://localhost/ada/tools"],
  ["the address of a cloud's settings", "https://169.254.169.254/ada/tools"],
  ["an internal address in version 6", "https://[::1]/ada/tools"],
  ["only an owner", "https://github.com/ada"],
  ["an owner with odd characters", "https://github.com/a_da/tools"],
  ["a repository with odd characters", "https://github.com/ada/to%20ols"],
  ["a repository that is a step up", "https://github.com/ada/%2e%2e/x"],
  ["another page", "https://github.com/ada/tools/issues/1"],
  ["a ref with odd characters", "https://github.com/ada/tools/tree/ma$in/x"],
  ["a ref that hides a slash", "https://github.com/ada/tools/tree/a%2Fb/x"],
  ["a ref that is a step up", "https://github.com/ada/tools/tree/..%2f/x"],
  ["a ref that is an option", "https://github.com/ada/tools/tree/-x/y"],
  ["a path that steps up", "https://github.com/ada/tools/tree/main/a%2F..%2Fb"],
  ["a backslash", "https://github.com\\@evil.test/ada/tools"],
  ["a line break", "https://github.com/ada/tools\n.evil.test"],
  ["a broken escape", "https://github.com/ada/tools/tree/main/%zz"],
  [
    "a very long text",
    `https://github.com/ada/tools/tree/main/${"a/".repeat(1_000)}`,
  ],
])("%s is refused", (_, address) => {
  expect(parseGitHubAddress(address)).toBeNull()
})
