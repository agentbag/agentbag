import {
  type Agent,
  agentsForPlugin,
  PluginInput,
  PluginSource,
  plainSource,
} from "@agentbag/contract"

/** The kinds of plugin that a person adds. Each fits its own agents. */
export const PLUGIN_KINDS = {
  marketplace: "Plugin of a marketplace",
  npm: "npm package for OpenCode",
  extension: "Gemini CLI extension",
}
export type PluginKind = keyof typeof PLUGIN_KINDS

export type PluginForm = {
  kind: PluginKind
  name: string
  marketplace: string
  /** `owner/repository`, or an address with https. */
  place: string
  /** A tag or a branch. */
  ref: string
  package: string
  version: string
  agents: string[]
  enabled: boolean
}

export const EMPTY_PLUGIN: PluginForm = {
  ...{ kind: "marketplace", name: "", marketplace: "", place: "", ref: "" },
  ...{ package: "", version: "", agents: ["claude"], enabled: true },
}

/** The agents that a kind is for. One that has a single agent asks nothing. */
export function agentsOfKind(kind: PluginKind): Agent[] {
  if (kind === "npm") return ["opencode"]
  if (kind === "extension") return ["gemini"]
  const source = { type: "github", repo: "a/b" } as const
  return agentsForPlugin({ marketplace: "any", source })
}

type Read<T> =
  { problem: { field: keyof PluginForm; message: string } } | { value: T }

const problem = (field: keyof PluginForm, message: string) => ({
  problem: { field, message },
})

const REPOSITORY = /^[^/\s:]+\/[^/\s:]+$/

/** The public place in the form, as far as it is filled in. */
export function sourceOf(form: PluginForm): Read<PluginSource> {
  if (form.kind === "npm") {
    const name = form.package.trim()
    const version = form.version.trim()
    const source = { type: "npm", package: name }
    if (!PluginSource.safeParse(source).success) {
      return problem("package", "Enter a package of npm, such as my-plugin.")
    }
    const { data } = PluginSource.safeParse({ ...source, version })
    return data
      ? { value: data }
      : problem(
          "version",
          "Enter one exact version, such as 1.2.3, so that every machine runs the same."
        )
  }
  const place = form.place.trim().replace(/\/+$/, "")
  const ref = form.ref.trim()
  const at = REPOSITORY.test(place)
    ? { type: "github", repo: place.replace(/\.git$/, "") }
    : { type: "git", url: place }
  const { data } = PluginSource.safeParse(at)
  const source = data && plainSource(data)
  if (!source || (form.kind === "extension" && source.type !== "github")) {
    return problem(
      "place",
      form.kind === "extension"
        ? "Enter a public repository on GitHub, such as owner/repository."
        : "Enter owner/repository, or a public address that starts with https:// and has no login in it."
    )
  }
  if (!ref) return { value: source }
  const pinned = PluginSource.safeParse({ ...source, ref }).data
  return pinned
    ? { value: pinned }
    : problem("ref", "Enter the name of a tag or a branch, or leave it empty.")
}

/** What the form makes, keeping what `current` holds beside the fields. */
export function readPluginForm(
  form: PluginForm,
  current?: PluginInput
): Read<PluginInput> {
  const read = sourceOf(form)
  if ("problem" in read) return read
  const source = read.value
  const { kind, enabled } = form
  const name =
    source.type === "npm"
      ? source.package
      : kind === "extension" && source.type === "github"
        ? (source.repo.split("/")[1] ?? "")
        : form.name.trim()
  const marketplace = form.marketplace.trim()
  const fitting = agentsOfKind(kind)
  const agents =
    kind === "marketplace"
      ? fitting.filter((agent) => form.agents.includes(agent))
      : fitting
  const made = {
    ...current,
    ...{ name, source, agents, enabled },
    ...(kind === "marketplace" ? { marketplace } : {}),
  }
  const { data, error } = PluginInput.safeParse(made)
  if (data) return { value: data }
  const wrong = new Set(error.issues.map(({ path }) => path[0]))
  if (kind === "extension") {
    return problem("place", "This repository's name does not fit an extension.")
  }
  if (wrong.has("marketplace")) {
    return problem(
      "marketplace",
      "Enter the name that the marketplace gives itself, such as acme-tools."
    )
  }
  if (wrong.has("agents")) return problem("agents", "Tick at least one agent.")
  return problem("name", "Enter the plugin's name, such as formatter.")
}

/** The form of a plugin that is in the bag. */
export function pluginFormOf(plugin: PluginInput): PluginForm {
  const { name, marketplace, source, agents, enabled } = plugin
  const isNpm = source.type === "npm"
  return {
    kind: isNpm
      ? "npm"
      : marketplace === undefined
        ? "extension"
        : "marketplace",
    name,
    marketplace: marketplace ?? "",
    place: isNpm ? "" : source.type === "github" ? source.repo : source.url,
    ref: isNpm ? "" : (source.ref ?? ""),
    package: isNpm ? source.package : "",
    version: isNpm ? (source.version ?? "") : "",
    agents,
    enabled,
  }
}
