import { type Manifest, PLAN_LIMITS } from "@agentbag/contract"
import { HOOK_SCRIPTS } from "@/lib/bag-items"
import {
  agentName,
  filesOf,
  type Group,
  groupItems,
  shortText,
} from "./bagContents"
import * as bags from "./bags"
import { groupsOf } from "./bagView"
import { planFor } from "./entitlements"
import {
  catalogue,
  latestManifests,
  layer,
  type Release,
  releaseHistory,
  releasesOf,
} from "./packs"

/*
 * What the Packs screen reads. Nothing here writes. A pack belongs to every
 * account; the bag it is shown for is always one of the account's own.
 */

/** A file of the user's that stands in the place of a pack's file. */
export type Override = { path: string; state: "changed" | "removed" }

/** What a pack holds: how many items of each kind. */
export type Holds = { kind: Group["kind"]; count: number }[]

/** `slug` picks a bag; without one, or with an unknown one, it is the oldest. */
export async function screen(accountId: string, slug?: string) {
  const all = await bags.list(accountId)
  const shown = all.find((each) => each.slug === slug) ?? all[0]
  if (!shown) return null
  const [head, packs, latest, plan] = await Promise.all([
    bags.headOf(accountId, shown.id),
    catalogue(accountId),
    latestManifests(),
    planFor(accountId),
  ])
  const releases = await releasesOf(accountId, head.packs)
  const overrides = overridesOf(releases, head.manifest)
  const { skipped } = layer(releases, head.manifest)

  const inBag = (packSlug: string, tier: string) => {
    const place = head.packs.findIndex((each) => each.slug === packSlug)
    const [ref, release] = [head.packs[place], releases[place]]
    if (!ref || !release) return null
    return {
      place,
      pin: ref.pin,
      version: release.version,
      /** Pro ended: the pack works on, and stays at the release it has. */
      held: tier === "paid" && !PLAN_LIMITS[plan].paidPacks,
      overrides: overrides.filter((each) => each.pack === packSlug),
      skipped: skipped
        .filter(({ source }) => source === packSlug)
        .map(({ path }) => path),
    }
  }

  return {
    plan,
    bags: all.map(({ id, name, slug }) => ({ id, name, slug })),
    bag: {
      id: shown.id,
      name: shown.name,
      slug: shown.slug,
      readOnly: shown.readOnly,
    },
    seq: head.seq,
    packs: packs.map((pack) => {
      const added = inBag(pack.slug, pack.tier)
      const release = added && releases[added.place]
      const manifest = release?.manifest ?? latest.get(pack.slug) ?? {}
      return {
        ...pack,
        agents: pack.agents.map(agentName),
        holds: holdsOf(manifest),
        inBag: added,
      }
    }),
  }
}

export type PackScreen = NonNullable<Awaited<ReturnType<typeof screen>>>
export type PackEntry = PackScreen["packs"][number]

function overridesOf(releases: Release[], own: Manifest) {
  // With the slugs for names, each file says which pack it belongs to.
  const slugs = releases.map(({ slug }) => slug)
  return filesOf(releases, slugs, own).flatMap(({ path, state, pack }) =>
    pack && (state === "changed" || state === "removed")
      ? [{ path, state, pack }]
      : []
  )
}

function filesIn(manifest: Manifest) {
  return filesOf([{ slug: "", version: "", manifest }], [""], {})
}

/** How many things of each kind a pack holds. */
export function holdsOf(manifest: Manifest): Holds {
  const groups = withoutScripts(groupItems(filesIn(manifest), new Map()))
  return groups.map(({ kind, items }) => ({ kind, count: items.length }))
}

function withoutScripts(groups: Group[]) {
  return groups
    .map(({ kind, items }) => ({
      kind,
      items: items.filter(({ id }) => id !== HOOK_SCRIPTS),
    }))
    .filter(({ items }) => items.length > 0)
}

/**
 * The items of one pack and its releases, newest first. The items are those of
 * the release that the bag uses, or of the latest one. Names and descriptions
 * only: the files of a paid pack are for those who can add it.
 */
export async function detail(
  accountId: string,
  { bagId, slug }: { bagId: string; slug: string }
) {
  const [{ packs }, history, latest] = await Promise.all([
    bags.headOf(accountId, bagId),
    releaseHistory(slug),
    latestManifests(),
  ])
  if (history.length === 0) return null
  const ref = packs.find((each) => each.slug === slug)
  const [used] = ref ? await releasesOf(accountId, [ref]) : []
  const manifest = used?.manifest ?? latest.get(slug) ?? {}
  const groups = await groupsOf(accountId, filesIn(manifest))
  return {
    releases: history,
    groups: withoutScripts(groups).map(({ kind, items }) => ({
      kind,
      items: items.map(({ id, title, description, facts, needs }) => ({
        id,
        // Instructions are titled with the name of their pack.
        title: title ? shortText(title) : null,
        description: description && shortText(description),
        facts: facts.map(shortText),
        needs,
      })),
    })),
  }
}

export type PackDetail = NonNullable<Awaited<ReturnType<typeof detail>>>
