import {
  type EnsureQueryDataOptions,
  type FetchQueryOptions,
  type QueryClient,
  type QueryKey,
  queryOptions,
} from "@tanstack/react-query"
import { recentActivity } from "@/server/functions/account"
import { describeDevice } from "@/server/functions/device"
import { authClient } from "./auth-client"
import { ask, type Problem } from "./problem"

/** Carries the problem, so a screen can tell an old sign-in from a failure. */
export class QueryProblem extends Error {
  readonly problem: Problem
  constructor(problem: Problem) {
    super(problem.message)
    this.problem = problem
  }
}

async function orThrow<T>(call: ReturnType<typeof ask<T>>) {
  const { data, problem } = await call
  if (problem) throw new QueryProblem(problem)
  return data
}

// The auth server says no at once and means it, so nothing here is retried.
export const passkeysQuery = queryOptions({
  queryKey: ["passkeys"],
  queryFn: () => orThrow(ask(authClient.passkey.listUserPasskeys())),
  retry: false,
})

export const sessionsQuery = queryOptions({
  queryKey: ["sessions"],
  queryFn: () => orThrow(ask(authClient.listSessions())),
  retry: false,
})

// Under the key of the sessions: what changes those is an event too.
export const activityQuery = queryOptions({
  queryKey: ["sessions", "activity"],
  queryFn: () => recentActivity(),
  retry: false,
  // Machines come and go on other pages.
  staleTime: 0,
})

export const deviceQuery = (userCode: string) =>
  queryOptions({
    queryKey: ["device", userCode],
    queryFn: () => describeDevice({ data: { userCode } }),
    // The answer turns to "unknown" once the person decides, so it is read once.
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    retry: false,
  })

/**
 * For the loader of a screen: starts reading what the screen shows while its link
 * is still being pressed, and does not wait for it. The server renders the
 * skeleton, so there it does nothing. What failed is left to the screen, whose
 * button asks again: it must not change under the pointer.
 */
export function readAhead<Data, Err, Key extends QueryKey>(
  client: QueryClient,
  query: FetchQueryOptions<Data, Err, Data, Key>
) {
  if (import.meta.env.SSR) return
  if (client.getQueryState(query.queryKey)?.status === "error") return
  void client.prefetchQuery(query)
}

/** Longer, and a button seems not to answer. */
const LONGEST_WAIT_MS = 300

/**
 * Reads what a window shows before it opens, so that it does not grow afterwards.
 * An answer that takes long, or none, does not keep the window from opening.
 */
export const readBeforeOpening = <Data, Err, Key extends QueryKey>(
  client: QueryClient,
  query: EnsureQueryDataOptions<Data, Err, Data, Key>
) =>
  Promise.race([
    client.ensureQueryData(query).catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, LONGEST_WAIT_MS)),
  ])
