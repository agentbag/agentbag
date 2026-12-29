import type { ApiError } from "@agentbag/contract"
import { and, eq, inArray } from "drizzle-orm"
import { auth } from "../auth"
import { client, db } from "../db"
import { bag } from "../db/schema"
import { CHANNEL } from "./notify"

/** Shorter than the time after which Cloudflare ends a silent connection. */
const HEARTBEAT_MS = 25_000

type Page = { send: (text: string) => void; end: () => void }

/** The open pages of each account, on this server. */
const pages = new Map<string, Set<Page>>()

let listening: Promise<unknown> | undefined

/** One connection of the database listens for every page. */
async function listen() {
  listening ??= client.listen(CHANNEL, forward, reload)
  try {
    await listening
  } catch (error) {
    listening = undefined
    throw error
  }
}

async function forward(bagId: string) {
  if (pages.size === 0) return
  try {
    const [row] = await db
      .select({ accountId: bag.accountId })
      .from(bag)
      .where(and(eq(bag.id, bagId), inArray(bag.accountId, [...pages.keys()])))
    for (const page of pages.get(row?.accountId ?? "") ?? []) {
      page.send(`event: bag\ndata: ${bagId}\n\n`)
    }
  } catch (error) {
    console.error("The change of a bag was not passed on:", error)
  }
}

/**
 * Runs each time the connection starts to listen. After a loss of it changes
 * were missed: the pages connect again by themselves and then fetch anew.
 */
function reload() {
  for (const page of [...pages.values()].flatMap((open) => [...open])) {
    page.end()
  }
}

function sessionOf(headers: Headers) {
  return auth.api.getSession({ headers, query: { disableRefresh: true } })
}

/**
 * `GET /api/events` for a page of the dashboard: the id of each bag of its
 * account that changes. A machine's credential does not open it.
 */
export async function openEvents({ headers }: Request) {
  const session = await sessionOf(headers)
  if (!session) {
    const error = { code: "unauthorized", message: "Sign in on the website" }
    return Response.json({ error } satisfies ApiError, {
      status: 401,
      headers: { "Cache-Control": "no-store" },
    })
  }
  await listen()
  return new Response(streamFor(session.user.id, headers), {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store, no-transform",
    },
  })
}

function streamFor(accountId: string, headers: Headers) {
  const encoder = new TextEncoder()
  let close = () => {}
  return new ReadableStream<Uint8Array>({
    start(controller) {
      let isOpen = true
      const page: Page = {
        send: (text) => {
          if (isOpen) controller.enqueue(encoder.encode(text))
        },
        end: () => {
          if (!isOpen) return
          close()
          controller.close()
        },
      }
      const heartbeat = setInterval(async () => {
        // A session that was ended elsewhere stops hearing about the account.
        const session = await sessionOf(headers).catch(() => null)
        if (session) page.send(": still here\n\n")
        else page.end()
      }, HEARTBEAT_MS)
      close = () => {
        isOpen = false
        clearInterval(heartbeat)
        const open = pages.get(accountId)
        open?.delete(page)
        if (open?.size === 0) pages.delete(accountId)
      }

      const open = pages.get(accountId) ?? new Set()
      pages.set(accountId, open.add(page))
      page.send(": open\n\n")
    },
    cancel: () => close(),
  })
}
