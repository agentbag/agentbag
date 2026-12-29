import { queryOptions } from "@tanstack/react-query"
import { packDetail, packScreen } from "@/server/functions/packs"
import { BAG_KEY } from "./bag-queries"

// Under the key of the bags: a change to a bag changes what these show.
export const packScreenQuery = (slug: string | undefined) =>
  queryOptions({
    queryKey: [...BAG_KEY, "packs", slug ?? null],
    queryFn: () => packScreen({ data: { slug } }),
    retry: false,
  })

export const packDetailQuery = (bagId: string, slug: string) =>
  queryOptions({
    queryKey: [...BAG_KEY, "pack", bagId, slug],
    queryFn: () => packDetail({ data: { bagId, slug } }),
    retry: false,
  })
