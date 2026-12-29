import { McpServer } from "@agentbag/contract"
import {
  type CatalogEntry,
  isNewer,
  usedBy,
  versionOf,
  withVersion,
} from "@/lib/mcp-catalog"
import { settings } from "../settings"
import * as bags from "./bags"
import * as bagView from "./bagView"
import * as blobs from "./blobs"
import * as mcpCatalog from "./mcpCatalog"

/*
 * What the MCP servers screen reads: our copy of the registry, next to the
 * servers of one bag. Nothing here writes, and nothing asks the registry.
 */

/** `slug` picks a bag as on the Bag screen. `null` without a bag. */
export async function screen(accountId: string, slug?: string) {
  const all = await bags.list(accountId)
  const shown = all.find((each) => each.slug === slug) ?? all[0]
  if (!shown) return null
  const [{ seq }, state] = await Promise.all([
    bags.headOf(accountId, shown.id),
    settings.mcpRegistryUrl ? mcpCatalog.catalogState() : null,
  ])
  return {
    bags: all.map(({ id, name, slug }) => ({ id, name, slug })),
    bag: {
      id: shown.id,
      name: shown.name,
      slug: shown.slug,
      readOnly: shown.readOnly,
    },
    seq,
    /** `null` when this server has no catalogue. */
    catalog: state,
  }
}

export type McpScreen = NonNullable<Awaited<ReturnType<typeof screen>>>

type BagServer = { path: string; server: McpServer }

/** The MCP servers that the machines of a bag receive. */
async function serversOf(accountId: string, bagId: string) {
  const state = await bags.headOf(accountId, bagId)
  const { groups } = await bagView.contentsNow(accountId, state)
  const files = groups
    .filter(({ kind }) => kind === "mcp")
    .flatMap(({ items }) => items.flatMap((item) => item.files))
    .filter((file) => file.state !== "removed")
  const hashes = files.map(({ sha256 }) => sha256)
  const { blobs: contents } = await blobs.read(accountId, bagId, hashes)
  const texts = new Map(contents.map(({ sha256, data }) => [sha256, data]))
  return files.flatMap(({ path, sha256 }): BagServer[] => {
    try {
      const text = Buffer.from(texts.get(sha256) ?? "", "base64").toString()
      return [{ path, server: McpServer.parse(JSON.parse(text)) }]
    } catch {
      return []
    }
  })
}

const usesOf = (entry: CatalogEntry, servers: BagServer[]) =>
  servers.flatMap(({ path, server }) => {
    const use = usedBy(entry, server)
    return use ? [{ path, server, ...use }] : []
  })

/** One page of the catalogue for a search, without the entries themselves. */
export async function search(
  accountId: string,
  { bagId, query, offset }: { bagId: string; query: string; offset: number }
) {
  if (!settings.mcpRegistryUrl) return { servers: [], next: null }
  const [found, own] = await Promise.all([
    mcpCatalog.search(query, offset),
    serversOf(accountId, bagId),
  ])
  return {
    next: found.next,
    servers: found.servers.map(({ entry, ...about }) => ({
      ...about,
      ...mcpCatalog.kindsOf(entry),
      isInBag: usesOf(entry, own).length > 0,
    })),
  }
}

export type CatalogRow = Awaited<ReturnType<typeof search>>["servers"][number]

/** One server of the catalogue, and what the bag has of it. */
export async function detail(
  accountId: string,
  { bagId, name }: { bagId: string; name: string }
) {
  if (!settings.mcpRegistryUrl) return null
  const [found, own] = await Promise.all([
    mcpCatalog.find(name),
    serversOf(accountId, bagId),
  ])
  if (!found) return null
  const { entry } = found
  return {
    ...found,
    inBag: usesOf(entry, own).map(({ path, server, index, version }) => {
      const newest = versionOf(entry, index)
      const canUpdate =
        version !== null &&
        newest !== null &&
        isNewer(newest, version) &&
        withVersion(server, entry) !== null
      const newer = canUpdate ? newest : null
      return { path, name: server.name, version, newer }
    }),
  }
}

export type CatalogDetail = NonNullable<Awaited<ReturnType<typeof detail>>>
