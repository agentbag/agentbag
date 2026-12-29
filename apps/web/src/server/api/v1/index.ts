import { LATEST_CLIENT_VERSION_HEADER, PRODUCT_NAME } from "@agentbag/contract"
import { settings } from "../../settings"
import { failure, handleError } from "./errors"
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
export const api = createRouter().basePath("/api/v1")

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

api.openAPIRegistry.registerComponent("securitySchemes", "machine", {
  type: "http",
  scheme: "bearer",
})
api.doc31("/openapi.json", {
  openapi: "3.1.0",
  info: { title: `${PRODUCT_NAME} API`, version: "1" },
  security: [{ machine: [] }],
})
