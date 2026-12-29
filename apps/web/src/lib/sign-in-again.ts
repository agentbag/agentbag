import { useRouter } from "@tanstack/react-router"
import { useCallback } from "react"
import { redirectSearch } from "./return-path"

/** The session ended while the page was open: sign in, then come back to it. */
export function useSignInAgain() {
  const router = useRouter()
  return useCallback(async () => {
    const { pathname, href } = router.latestLocation
    // Several answers can say it at once. The first one leads there.
    if (pathname === "/sign-in") return
    await router.navigate({
      to: "/sign-in",
      search: redirectSearch({ redirect: href }),
    })
  }, [router])
}
