import type { ApiError } from "@agentbag/contract"
import type { Context } from "hono"
import { HTTPException } from "hono/http-exception"
import type { ContentfulStatusCode } from "hono/utils/http-status"
import type { z } from "zod"
import { ServiceError, type ServiceErrorCode } from "../../services/errors"

const STATUS: Record<ServiceErrorCode, ContentfulStatusCode> = {
  conflict: 409,
  unauthorized: 401,
  forbidden_plan: 403,
  not_found: 404,
  validation: 400,
  missing_blobs: 409,
  unknown_base: 409,
  path_collision: 409,
  hash_mismatch: 422,
  secret_detected: 422,
  too_large: 413,
  storage_full: 413,
  rate_limited: 429,
  authorization_pending: 400,
  slow_down: 400,
  expired_token: 400,
  access_denied: 400,
  internal: 500,
}

function envelope(code: string, message: string, details?: unknown): ApiError {
  return { error: { code, message, ...(details !== undefined && { details }) } }
}

export function failure(
  c: Context,
  code: ServiceErrorCode,
  message: string,
  details?: unknown
) {
  if (code === "unauthorized") c.header("WWW-Authenticate", "Bearer")
  return c.json(envelope(code, message, details), STATUS[code])
}

/** Names the fields that are wrong, never what was in them. */
export function invalidRequest(c: Context, error: z.core.$ZodError) {
  const details = error.issues.map(({ path, message }) => ({
    path: path.join("."),
    message,
  }))
  return failure(c, "validation", "The request is not valid", details)
}

export function handleError(error: Error, c: Context) {
  if (error instanceof ServiceError) {
    if (error.code === "rate_limited") {
      const { retryAfter } = error.details as { retryAfter: number }
      c.header("Retry-After", String(retryAfter))
    }
    return failure(c, error.code, error.message, error.details)
  }
  // Hono's own refusals: a body that is not JSON, or of another type.
  if (error instanceof HTTPException && error.status < 500) {
    return c.json(envelope("validation", error.message), error.status)
  }
  console.error(`${c.req.method} ${c.req.path} failed:`, error)
  return failure(c, "internal", "Something went wrong on our side")
}
