import { useQuery } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { LoadProblem } from "@/components/bag/parts"
import {
  PublicPage,
  PublicPageSkeleton,
} from "@/components/profile/public-page"
import { PageHeader } from "@/components/shell/app-shell"
import { pageHead } from "@/lib/page-title"
import { profileQuery } from "@/lib/profile-queries"
import { readAhead } from "@/lib/queries"

export const Route = createFileRoute("/_app/public-page")({
  loader: ({ context }) => readAhead(context.queryClient, profileQuery),
  head: pageHead("Public page"),
  component: PublicPageScreen,
})

function PublicPageScreen() {
  const { data: screen, error, refetch } = useQuery(profileQuery)
  return (
    <>
      <PageHeader
        title="Public page"
        description="Show others which skills and packs you use."
      />
      {error && !screen && (
        <LoadProblem error={error} what="Your page" onRetry={refetch} />
      )}
      {!error && !screen && <PublicPageSkeleton />}
      {screen && <PublicPage screen={screen} />}
    </>
  )
}
