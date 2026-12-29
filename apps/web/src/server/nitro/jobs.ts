import { definePlugin } from "nitro"
import { startJobs } from "../jobs"

const RETRY_MS = 30_000

/** Runs the background jobs in the server, and stops them with it. */
export default definePlugin((nitroApp) => {
  let stop = async () => {}
  let retry: NodeJS.Timeout | undefined
  const start = async () => {
    try {
      const boss = await startJobs()
      stop = () => boss.stop({ timeout: 5000 })
    } catch (error) {
      console.error("The background jobs did not start:", error)
      retry = setTimeout(start, RETRY_MS)
    }
  }
  start()
  nitroApp.hooks.hook("close", () => {
    clearTimeout(retry)
    return stop()
  })
})
