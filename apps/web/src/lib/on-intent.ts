/** Shorter than a person stays on what they press. */
const DWELL_MS = 50

let waiting: ReturnType<typeof setTimeout> | undefined

/**
 * For what opens a window: `read` runs when a person is about to press it, so the
 * window has its content when it opens. Passing over it reads nothing.
 */
export const onIntent = (read: () => void) => ({
  onPointerEnter: () => {
    clearTimeout(waiting)
    waiting = setTimeout(read, DWELL_MS)
  },
  onPointerLeave: () => clearTimeout(waiting),
  // A finger does not hover.
  onPointerDown: read,
  onFocus: read,
})
