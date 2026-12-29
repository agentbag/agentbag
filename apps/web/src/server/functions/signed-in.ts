import { redirect } from "@tanstack/react-router"
import { getRequestHeaders } from "@tanstack/react-start/server"
import { auth } from "../auth"

/** The account of the session, never one that the browser names. */
export async function signedInAccount() {
  const current = await auth.api.getSession({ headers: getRequestHeaders() })
  if (!current) throw redirect({ to: "/sign-in" })
  return current.user.id
}
