import { auth } from "./auth"
import { pictureOf } from "./services/mcpPictures"

/** Only for who is signed in: nobody else may make this server read an address. */
export async function mcpPictureResponse(request: Request) {
  const { headers } = request
  const session = await auth.api.getSession({
    headers,
    query: { disableRefresh: true },
  })
  if (!session) return none(401)
  const name = new URL(request.url).searchParams.get("name") ?? ""
  const picture =
    name.length <= 200 ? await pictureOf(session.user.id, name) : null
  if (picture === "limited") return none(429)
  if (picture === "busy") return none(503)
  if (!picture) return none(404)
  return new Response(new Uint8Array(picture.bytes), {
    headers: {
      "content-type": picture.type,
      "cache-control": "private, max-age=604800",
      // Opened by itself it is still a picture and nothing else.
      "content-security-policy": "default-src 'none'; sandbox",
      "x-content-type-options": "nosniff",
    },
  })
}

const none = (status: number) =>
  new Response(null, { status, headers: { "cache-control": "no-store" } })
