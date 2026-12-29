import { queryOptions } from "@tanstack/react-query"
import { profilePreview, profileScreen } from "@/server/functions/profile"
import { BAG_KEY } from "./bag-queries"

// Under the key of the bags: what is visible changes with the bag.
export const profileQuery = queryOptions({
  queryKey: [...BAG_KEY, "profile"],
  queryFn: () => profileScreen(),
  retry: false,
})

export const profilePreviewQuery = (bagId: string) =>
  queryOptions({
    queryKey: [...BAG_KEY, "profile-preview", bagId],
    queryFn: () => profilePreview({ data: { bagId } }),
    retry: false,
  })
