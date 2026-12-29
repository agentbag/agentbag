// The order matters: Edge and Opera also call themselves Chrome, and Chrome
// calls itself Safari.
const BROWSERS: [RegExp, string][] = [
  [/\bEdg(e|A|iOS)?\//, "Edge"],
  [/\bOPR\//, "Opera"],
  [/\bSamsungBrowser\//, "Samsung Internet"],
  [/\b(Firefox|FxiOS)\//, "Firefox"],
  [/\b(Chrome|CriOS|HeadlessChrome)\//, "Chrome"],
  [/\bSafari\//, "Safari"],
]

const SYSTEMS: [RegExp, string][] = [
  [/iPhone/, "iPhone"],
  [/iPad/, "iPad"],
  [/Android/, "Android"],
  [/Windows/, "Windows"],
  [/Mac OS X|Macintosh/, "macOS"],
  [/CrOS/, "ChromeOS"],
  [/Linux/, "Linux"],
]

function firstMatch(names: [RegExp, string][], text: string) {
  return names.find(([pattern]) => pattern.test(text))?.[1]
}

/** Turns a user agent into words such as "Chrome on Windows". */
export function describeBrowser(userAgent: string | null | undefined) {
  const text = userAgent ?? ""
  const browser = firstMatch(BROWSERS, text)
  const system = firstMatch(SYSTEMS, text)
  if (browser && system) return `${browser} on ${system}`
  return browser ?? system ?? "Unknown browser"
}
