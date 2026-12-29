import { describe, expect, test } from "vitest"
import {
  EMPTY_PLUGIN,
  type PluginForm,
  pluginFormOf,
  readPluginForm,
} from "./plugin-form"

const filled: PluginForm = {
  ...EMPTY_PLUGIN,
  name: "formatter",
  marketplace: "acme-tools",
  place: "acme/tools",
}
const madeFrom = (form: PluginForm) => {
  const read = readPluginForm(form)
  if ("problem" in read) throw new Error(read.problem.message)
  return read.value
}
const fieldOf = (form: PluginForm) => {
  const read = readPluginForm(form)
  return "problem" in read ? read.problem.field : null
}

describe("the form of a plugin", () => {
  test.each([
    ["acme/tools"],
    ["https://github.com/acme/tools"],
    [" https://github.com/acme/tools.git/ "],
  ])("%s is the repository on GitHub", (place) => {
    expect(madeFrom({ ...filled, place })).toEqual({
      name: "formatter",
      marketplace: "acme-tools",
      source: { type: "github", repo: "acme/tools" },
      agents: ["claude"],
      enabled: true,
    })
  })

  test("another address, a tag, a package and an extension", () => {
    const place = "https://git.example.com/a/b.git"
    expect(madeFrom({ ...filled, place, ref: "v1.2" }).source).toEqual({
      ...{ type: "git", url: place, ref: "v1.2" },
    })
    expect(
      madeFrom({ ...filled, kind: "npm", package: "@a/b", version: "1.2.3" })
    ).toEqual({
      name: "@a/b",
      source: { type: "npm", package: "@a/b", version: "1.2.3" },
      agents: ["opencode"],
      enabled: true,
    })
    expect(
      madeFrom({ ...filled, kind: "extension", place: "acme/security" })
    ).toEqual({
      name: "security",
      source: { type: "github", repo: "acme/security" },
      agents: ["gemini"],
      enabled: true,
    })
  })

  test("a wrong field is named", () => {
    expect(fieldOf({ ...filled, name: "" })).toBe("name")
    expect(fieldOf({ ...filled, marketplace: "a b" })).toBe("marketplace")
    expect(fieldOf({ ...filled, agents: [] })).toBe("agents")
    expect(fieldOf({ ...filled, ref: "a b" })).toBe("ref")
    for (const place of [
      "",
      "../tools",
      "/home/ada/tools",
      "C:\\tools",
      "http://git.example.com/a/b",
      "https://ada:token@git.example.com/a/b",
      "https://git.example.com/a/b?token=x",
      "git@github.com:acme/tools.git",
      "https://git.office.internal/a/b",
    ]) {
      expect(fieldOf({ ...filled, place })).toBe("place")
    }
    const npm = { ...filled, kind: "npm" as const, package: "a" }
    expect(fieldOf({ ...npm, version: "latest" })).toBe("version")
    expect(fieldOf({ ...npm, version: "" })).toBe("version")
    expect(fieldOf({ ...npm, package: "a b" })).toBe("package")
  })

  test("a plugin of the bag comes back as it was", () => {
    const plugin = { ...madeFrom(filled), note: "of a later version" }
    expect(readPluginForm(pluginFormOf(plugin), plugin)).toEqual({
      value: plugin,
    })
  })
})
