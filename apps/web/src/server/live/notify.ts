import { client } from "../db"

export const CHANNEL = "bag_changed"

/**
 * Tells every open page that a bag changed. Call it after the commit. A page
 * that misses it sees the change at its next load, so a failure is only logged.
 */
export async function notifyBag(bagId: string) {
  try {
    await client.notify(CHANNEL, bagId)
  } catch (error) {
    console.error("The change of a bag was not announced:", error)
  }
}
