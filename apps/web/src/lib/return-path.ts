const HOME = "/bag"

/**
 * Where to go after signing in. The value comes from the address bar, so
 * anything that is not a page of this site leads to the start page.
 */
export function returnPath(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/")) return HOME
  // Browsers read "/\" like "//", and both lead to another site.
  if (/^\/[/\\]/.test(value) || /[\t\r\n]/.test(value)) return HOME
  return value
}

/** Reads `?redirect=` and leaves it out when it says nothing. */
export function redirectSearch(search: Record<string, unknown>) {
  const target = returnPath(search.redirect)
  return target === HOME ? {} : { redirect: target }
}

const KEY = "return-path"
const KEEP_MS = 60 * 60 * 1000

/**
 * Signing up goes through a mail, whose link has a fixed address. The browser
 * remembers where the person was going, as long as that link works.
 */
export function rememberReturnPath(path: string | undefined) {
  try {
    if (!path) return localStorage.removeItem(KEY)
    const until = Date.now() + KEEP_MS
    localStorage.setItem(KEY, JSON.stringify({ path, until }))
  } catch {
    // Without storage the person lands on the start page.
  }
}

export function takeReturnPath(): { redirect?: string } {
  try {
    const { path, until } = JSON.parse(localStorage.getItem(KEY) ?? "{}")
    localStorage.removeItem(KEY)
    return until > Date.now() ? redirectSearch({ redirect: path }) : {}
  } catch {
    return {}
  }
}
