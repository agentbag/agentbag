import { LATEST_CLIENT_VERSION_HEADER } from "@agentbag/contract"
import { settings } from "../../settings"
import { failure, handleError } from "./errors"
import { API_PATH, describeApi } from "./openapi"
import { createRouter, limitAddress } from "./router"
import { bagRoutes } from "./routes/bags"
import { deviceRoutes } from "./routes/device"
import { machineRoutes } from "./routes/machine"
import { packRoutes } from "./routes/packs"
import { versionRoutes } from "./routes/versions"

/**
 * The API of the command line tool. A tool names itself in `X-Client-Version`
 * and is told the newest one; it is never refused for being old.
 */
export const api = createRouter().basePath(API_PATH)

api.onError(handleError)
api.notFound((c) => failure(c, "not_found", "There is nothing here"))

api.use(async (c, next) => {
  await next()
  c.header("Cache-Control", "no-store")
  if (settings.latestClientVersion) {
    c.header(LATEST_CLIENT_VERSION_HEADER, settings.latestClientVersion)
  }
})

// Room for a few machines behind one address that make their first push at once.
api.use(limitAddress("api", 6000, 60))

api.route("/", deviceRoutes)
api.route("/", machineRoutes)
api.route("/", bagRoutes)
api.route("/", versionRoutes)
api.route("/", packRoutes)

let description: ReturnType<typeof describeApi> | undefined
// Without a token, like the sign-in of a machine: who has none reads it first.
api.get("/openapi.json", (c) => {
  description ??= describeApi(api.openAPIRegistry)
  return c.json(description)
})
