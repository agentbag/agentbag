import type { QueryClient } from "@tanstack/react-query"
import { highlightCode } from "@/components/reui/code-block/code-block-highlight"
import {
  bagFileChangeQuery,
  bagFileQuery,
  bagVersionQuery,
} from "@/lib/bag-queries"
import { readAhead } from "@/lib/queries"
import type { Item, ItemFile } from "@/server/services/bagContents"
import type { VersionDetail } from "@/server/services/bagView"
import { extensionOf } from "./text"

/** With more files than this a version shows them closed. */
export const MOST_OPEN = 5

/** The file that an item shows when it opens. */
export const firstFile = ({ files }: Item) =>
  files.find((file) => file.name === "SKILL.md") ?? files[0]

export function readFileAhead(
  client: QueryClient,
  bagId: string,
  file: ItemFile | undefined
) {
  if (!file) return
  readAhead(client, bagFileQuery(bagId, file.path, file.sha256))
  // The code that colours it is fetched on first use.
  void highlightCode("", { language: extensionOf(file.path) })
}

/** The changes that a version shows when it opens, down to the first few. */
export const firstChanges = (
  bagId: string,
  seq: number,
  { conflicts, files }: VersionDetail
) => [
  ...conflicts
    .slice(0, MOST_OPEN)
    .map(({ path }) =>
      bagFileChangeQuery({ bagId, seq, path, compare: "replaced" })
    ),
  ...(files.length <= MOST_OPEN ? files : []).map(({ path }) =>
    bagFileChangeQuery({ bagId, seq, path, compare: "parent" })
  ),
]

export async function readVersionAhead(
  client: QueryClient,
  bagId: string,
  seq: number
) {
  const query = bagVersionQuery(bagId, seq)
  if (client.getQueryState(query.queryKey)?.status === "error") return
  await client.prefetchQuery(query)
  const version = client.getQueryData(query.queryKey)
  if (!version) return
  for (const change of firstChanges(bagId, seq, version))
    readAhead(client, change)
}
