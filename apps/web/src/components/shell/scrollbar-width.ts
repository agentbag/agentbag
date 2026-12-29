import { useEffect } from "react"

function scrollbarWidth() {
  const outer = document.createElement("div")
  outer.style.cssText =
    "position:absolute;visibility:hidden;width:100px;overflow:scroll"
  const inner = outer.appendChild(document.createElement("div"))
  document.body.append(outer)
  const width =
    outer.getBoundingClientRect().width - inner.getBoundingClientRect().width
  outer.remove()
  return width
}

/**
 * Tells the stylesheet how wide the page's scrollbar is, as `--scrollbar-width`:
 * the page keeps that room while a window is open over it. No stylesheet can ask.
 */
export function useScrollbarWidth() {
  useEffect(() => {
    const { style } = document.documentElement
    const measure = () =>
      style.setProperty("--scrollbar-width", `${scrollbarWidth()}px`)
    measure()
    // Zooming changes it, and is a resize.
    window.addEventListener("resize", measure)
    return () => window.removeEventListener("resize", measure)
  }, [])
}
