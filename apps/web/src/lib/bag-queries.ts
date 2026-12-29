import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query"
import {
  bagFile,
  bagFileChange,
  bagHistory,
  bagScreen,
  bagVersion,
} from "@/server/functions/bag"

/** The key of everything that a change to a bag makes old. */
export const BAG_KEY = ["bag"]

// A failure is shown at once, with a button to try again.
const shared = { retry: false } as const

export const bagScreenQuery = (slug: string | undefined) =>
  queryOptions({
    ...shared,
    queryKey: [...BAG_KEY, "screen", slug ?? null],
    queryFn: () => bagScreen({ data: { slug } }),
  })

export const bagHistoryQuery = (bagId: string) =>
  infiniteQueryOptions({
    ...shared,
    queryKey: [...BAG_KEY, "history", bagId],
    queryFn: ({ pageParam }) =>
      bagHistory({ data: { bagId, before: pageParam } }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: ({ next }) => next ?? undefined,
  })

export const bagVersionQuery = (bagId: string, seq: number) =>
  queryOptions({
    ...shared,
    queryKey: [...BAG_KEY, "version", bagId, seq],
    queryFn: () => bagVersion({ data: { bagId, seq } }),
  })

/** The hash is in the key, so a file that changed is read again. */
export const bagFileQuery = (bagId: string, path: string, sha256: string) =>
  queryOptions({
    ...shared,
    queryKey: ["bag-file", bagId, path, sha256],
    queryFn: () => bagFile({ data: { bagId, path } }),
  })

/** All of a file, to edit it. What is being edited is not read again. */
export const wholeFileQuery = (bagId: string, path: string, sha256: string) =>
  queryOptions({
    ...shared,
    queryKey: ["bag-file", bagId, path, sha256, "whole"],
    queryFn: () => bagFile({ data: { bagId, path, whole: true } }),
    staleTime: Number.POSITIVE_INFINITY,
  })

/** Versions are never edited, so this stays right. */
export const bagFileChangeQuery = (change: {
  bagId: string
  seq: number
  path: string
  compare: "parent" | "replaced"
}) =>
  queryOptions({
    ...shared,
    queryKey: ["bag-file-change", change],
    queryFn: () => bagFileChange({ data: change }),
    staleTime: Number.POSITIVE_INFINITY,
  })
