import type { Sql } from "postgres"

const DATABASE_TIMEOUT_MS = 2000

/** Answers for the health check of Compose and of a proxy: is this build serving? */
export async function healthResponse(
  sql: Sql,
  timeoutMs = DATABASE_TIMEOUT_MS
) {
  const headers = { "Cache-Control": "no-store" }
  try {
    await answersWithin(sql`select 1`, timeoutMs)
  } catch (error) {
    console.error("Health check failed:", error)
    return Response.json({ status: "unavailable" }, { status: 503, headers })
  }
  const version = process.env.APP_REVISION || "dev"
  return Response.json({ status: "ok", version }, { headers })
}

/** After an outage the client delays its next connection, which would hold the answer back. */
async function answersWithin(query: PromiseLike<unknown>, timeoutMs: number) {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`No answer from PostgreSQL in ${timeoutMs} ms`)),
      timeoutMs
    )
  })
  try {
    await Promise.race([query, timeout])
  } finally {
    clearTimeout(timer)
  }
}
