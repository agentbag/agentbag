import { createFileRoute, notFound } from "@tanstack/react-router"
import { OwnServerBag, ownServerBagHead } from "@/components/profile/public-bag"
import { Handle } from "@/lib/handles"
import { bagPage } from "@/server/functions/profile"

export const Route = createFileRoute("/$handle")({
  loader: async ({ params: { handle } }) => {
    if (!Handle.safeParse(handle).success) throw notFound()
    const bag = await bagPage({ data: { handle } })
    if (!bag) throw notFound()
    return bag
  },
  head: ({ loaderData: bag }) => (bag ? ownServerBagHead(bag.handle) : {}),
  component: () => <OwnServerBag bag={Route.useLoaderData()} />,
})
