import { useQueryClient } from "@tanstack/react-query"
import { useEffect } from "react"
import { BAG_KEY } from "@/lib/bag-queries"

const RECONNECT_MS = 5_000

/** Reads the bag again whenever the server says that one changed. */
export function useLiveBags() {
  const queryClient = useQueryClient()
  useEffect(() => {
    let events: EventSource
    let timer: ReturnType<typeof setTimeout> | undefined
    const refetch = () =>
      void queryClient.invalidateQueries({ queryKey: BAG_KEY })
    const connect = () => {
      events = new EventSource("/api/events")
      // Changes made while there was no connection were missed.
      events.addEventListener("open", refetch)
      events.addEventListener("bag", refetch)
      events.addEventListener("error", () => {
        // The browser tries again by itself, but not after an error answer.
        if (events.readyState !== EventSource.CLOSED) return
        clearTimeout(timer)
        timer = setTimeout(connect, RECONNECT_MS)
      })
    }
    connect()
    return () => {
      clearTimeout(timer)
      events.close()
    }
  }, [queryClient])
}
