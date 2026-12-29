import { getRouteApi, notFound } from "@tanstack/react-router"
import { serverInfo } from "@/server/functions/server-info"

const app = getRouteApi("/_app")

/** For the screens of the signed-in app. */
export const useServer = () => app.useLoaderData().server

/**
 * For the loader of a screen that a self-hosted server does not have. Nothing
 * leads there on such a server, so only a page load has to be refused.
 */
export async function refuseWhenSelfHosted() {
  if (!import.meta.env.SSR) return
  if ((await serverInfo()).selfHosted) throw notFound()
}
