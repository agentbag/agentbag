import { readBody } from "../read-body"
import { auth } from "./index"

const LARGEST_BODY = 64 * 1024

function refuse(status: number, code: string, message: string) {
  return Response.json({ code, message }, { status })
}

/** PostgreSQL cannot store the character NUL, and nobody types it. */
function hasNul(url: string, contentType: string, body: string) {
  const inForm = contentType.includes("form") && body.includes("%00")
  return url.includes("%00") || inForm || /(?<!\\)(\\\\)*\\u0000/.test(body)
}

/**
 * Answers `/api/auth/*`. These routes know only the session cookie. A machine's
 * credential belongs to `/api/v1` and is refused here before anything reads it.
 */
export function createAuthHandler(
  handler: (request: Request) => Promise<Response>
) {
  return async (request: Request) => {
    const { headers, method, url } = request
    if (/^bearer\b/i.test(headers.get("authorization") ?? "")) {
      return refuse(401, "UNAUTHORIZED", "Sign in on the website")
    }
    const body = request.body
      ? await readBody(request.body, LARGEST_BODY)
      : undefined
    if (body === null) {
      return refuse(413, "PAYLOAD_TOO_LARGE", "The request is too large")
    }
    const contentType = headers.get("content-type") ?? ""
    if (hasNul(url, contentType, body?.toString() ?? "")) {
      return refuse(400, "INVALID_INPUT", "The request has a NUL character")
    }

    try {
      const response = await handler(
        new Request(url, { method, headers, body })
      )
      if (response.status < 500) return response
      // Better Auth logged why.
    } catch (error) {
      console.error("A request to /api/auth failed:", error)
    }
    const message = "Something went wrong on our side"
    return Response.json(
      { error: { code: "internal", message } },
      { status: 500 }
    )
  }
}

export const handleAuthRequest = createAuthHandler(auth.handler)
