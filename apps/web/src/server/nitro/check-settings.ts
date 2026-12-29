import { definePlugin } from "nitro"
import { whySignUpIsClosed } from "../auth/sign-up"
import { settings } from "../settings"

/** Reads the settings at start, so a missing one stops the server at once. */
export default definePlugin(() => {
  const closed = whySignUpIsClosed(settings, Boolean(import.meta.dev))
  if (closed) console.warn(closed)
})
