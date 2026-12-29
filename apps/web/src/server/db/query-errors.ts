import { DrizzleQueryError } from "drizzle-orm/errors"
import { PgPreparedQuery } from "drizzle-orm/pg-core"
import postgres from "postgres"

/** A failed query, with everything in it that is safe to log. */
export class QueryError extends Error {
  /** PostgreSQL's code, such as `23505`, or the driver's own. */
  readonly code: string

  constructor(query: string, cause: unknown) {
    const { code, reason } = explain(cause)
    super(`${reason}\nFailed query: ${query}`)
    this.name = "QueryError"
    this.code = code
  }
}

function explain(cause: unknown) {
  if (cause instanceof postgres.PostgresError) {
    // Class 22 is about a wrong value, and its messages quote it.
    const message = cause.code.startsWith("22") ? "wrong value" : cause.message
    return { code: cause.code, reason: `${cause.code} ${message}` }
  }
  const code =
    cause instanceof Error && "code" in cause ? String(cause.code) : "unknown"
  return { code, reason: `${code} from the database driver` }
}

type Run = (
  this: unknown,
  query: string,
  params: unknown[],
  run: () => Promise<unknown>
) => Promise<unknown>

/**
 * Drizzle puts the values of a failed query into its error, and PostgreSQL adds
 * the ones it stumbled over. Those are tokens and addresses, and errors end up
 * in logs: ours, Better Auth's and the server's. So no error leaves the
 * database layer with a value in it.
 */
export function keepValuesOutOfErrors() {
  const prepared = PgPreparedQuery.prototype as unknown as {
    queryWithCache: Run & { guarded?: true }
  }
  const run = prepared.queryWithCache
  if (typeof run !== "function") {
    throw new Error("Drizzle changed: query errors would carry their values")
  }
  if (run.guarded) return
  const guarded: Run & { guarded?: true } = async function (query, params, go) {
    try {
      return await run.call(this, query, params, go)
    } catch (error) {
      if (!(error instanceof DrizzleQueryError)) throw error
      throw new QueryError(error.query, error.cause)
    }
  }
  guarded.guarded = true
  prepared.queryWithCache = guarded
}
