/**
 * The one way a JSON value is written into a bag: sorted keys, two spaces, a
 * final newline. Equal values always give equal bytes, so an equal hash.
 */
export function canonicalJson(value: unknown): string {
  return `${JSON.stringify(value, sortKeys, 2)}\n`
}

function sortKeys(_key: string, value: unknown): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return value
  return Object.fromEntries(
    Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))
  )
}
