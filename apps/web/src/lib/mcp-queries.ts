import {
  infiniteQueryOptions,
  keepPreviousData,
  queryOptions,
} from "@tanstack/react-query"
import { mcpDetail, mcpScreen, searchMcp } from "@/server/functions/mcp"
import { BAG_KEY } from "./bag-queries"
import type { RunKind } from "./mcp-catalog"

// Under the key of the bags: they say which servers a bag has already.
export const mcpScreenQuery = (slug: string | undefined) =>
  queryOptions({
    queryKey: [...BAG_KEY, "mcp", slug ?? null],
    queryFn: () => mcpScreen({ data: { slug } }),
    retry: false,
  })

export type McpSearch = {
  query: string
  /** How it runs. Without one, any way. */
  kind?: RunKind | undefined
  /** Only the servers that the bag has. */
  inBag: boolean
}

export const mcpSearchQuery = (bagId: string, search: McpSearch) =>
  infiniteQueryOptions({
    queryKey: [...BAG_KEY, "mcp-search", bagId, search],
    queryFn: ({ pageParam }) =>
      searchMcp({ data: { bagId, ...search, offset: pageParam } }),
    initialPageParam: 0,
    getNextPageParam: ({ next }) => next ?? undefined,
    // The list stays while the next search is on its way.
    placeholderData: keepPreviousData,
    retry: false,
  })

export const mcpDetailQuery = (bagId: string, name: string) =>
  queryOptions({
    queryKey: [...BAG_KEY, "mcp-server", bagId, name],
    queryFn: () => mcpDetail({ data: { bagId, name } }),
    retry: false,
  })
