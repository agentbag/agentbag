import { PgBoss } from "pg-boss"
import { startBillingJobs } from "../billing/door"
import { copyCatalog, isCatalogMissing } from "../services/mcpCatalog"
import { settings } from "../settings"
import { removeOldHistory } from "./blobs"
import { logFailure } from "./log-failure"

const REMOVE_UNUSED_BLOBS = "remove-unused-blobs"
const COPY_MCP_CATALOG = "copy-mcp-catalog"

/** Once a day, and at the first start, when there is nothing to show yet. */
async function copyMcpCatalog(boss: PgBoss) {
  const queue = COPY_MCP_CATALOG
  await boss.createQueue(queue, {
    // Two copies at once would only do the same work twice.
    policy: "exclusive",
    expireInSeconds: 60 * 60,
    retryLimit: 3,
    retryDelay: 15 * 60,
  })
  if (!settings.mcpRegistryUrl) {
    await boss.unschedule(queue)
    return
  }
  await boss.schedule(queue, "40 3 * * *", null, { tz: "UTC" })
  await boss.work(queue, { pollingIntervalSeconds: 60 }, () =>
    logFailure(queue, async () => {
      const copied = await copyCatalog()
      console.log(`Copied ${copied?.stored ?? 0} servers of the MCP Registry`)
    })
  )
  if (await isCatalogMissing()) await boss.send(queue)
}

/**
 * Starts the background jobs. Each server does it: pg-boss gives every run of a
 * schedule to one of them. It keeps its tables in a schema of its own.
 */
export async function startJobs(schema = "pgboss") {
  const { databaseUrl: connectionString } = settings
  const boss = new PgBoss({
    connectionString,
    schema,
    max: 3,
    useListenNotify: true,
  })
  boss.on("error", (error) => console.error("A background job failed:", error))
  try {
    await boss.start()
    await boss.createQueue(REMOVE_UNUSED_BLOBS, { expireInSeconds: 60 * 60 })
    // Every night, before the backup.
    await boss.schedule(REMOVE_UNUSED_BLOBS, "10 2 * * *", null, { tz: "UTC" })
    await boss.work(REMOVE_UNUSED_BLOBS, { pollingIntervalSeconds: 60 }, () =>
      logFailure(REMOVE_UNUSED_BLOBS, async () => {
        const { versions, blobs } = await removeOldHistory()
        console.log(`Removed ${versions} versions and ${blobs} blobs`)
      })
    )
    if (!settings.selfHosted) await startBillingJobs(boss)
    await copyMcpCatalog(boss)
  } catch (error) {
    await boss.stop({ graceful: false })
    throw error
  }
  return boss
}
