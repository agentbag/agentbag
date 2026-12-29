/** What went wrong, in words for the person, and the field it belongs to. */
export type Problem = { message: string; field?: string; code?: string }

type Failure = { code?: string; status: number }
type Answer<T> =
  { data: T; error: null } | { data: unknown; error: Partial<Failure> | null }

const MESSAGES: Record<string, string> = {
  ACCOUNT_TEMPORARILY_LOCKED:
    "Too many wrong codes. Wait 15 minutes, then try again.",
  CREDENTIAL_ACCOUNT_NOT_FOUND: "This account has no password yet.",
  EMAIL_NOT_VERIFIED:
    "This address is not confirmed yet. Sign up again to get a new link.",
  EMAIL_PASSWORD_SIGN_UP_DISABLED: "Sign-up is closed at the moment.",
  ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED:
    "This device already has a passkey for your account.",
  INVALID_BACKUP_CODE: "That backup code is wrong or was used before.",
  INVALID_CODE: "That code is wrong or too old. Enter the newest one.",
  INVALID_EMAIL: "Enter a valid email address.",
  INVALID_EMAIL_OR_PASSWORD: "The email address or password is wrong.",
  INVALID_ORIGIN:
    "This is not the address the server is set up for. Open it at its own address.",
  INVALID_PASSWORD: "That password is wrong.",
  INVALID_TWO_FACTOR_COOKIE:
    "This sign-in took too long. Enter your password again.",
  PASSWORD_TOO_LONG: "Use at most 128 characters.",
  PASSWORD_TOO_SHORT: "This password is too short.",
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE:
    "Too many wrong codes. Enter your password again.",
}

/** What the browser reports when its passkey window ends without a passkey. */
const PASSKEY_CANCELLED = new Set([
  "AUTH_CANCELLED",
  "ERROR_CEREMONY_ABORTED",
  "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY",
])

const CAPTCHA = new Set([
  "MISSING_RESPONSE",
  "VERIFICATION_FAILED",
  "SERVICE_UNAVAILABLE",
  "UNKNOWN_ERROR",
])

function describe({ code = "", status }: Failure) {
  if (status === 429 && !(code in MESSAGES)) {
    return "Too many tries. Wait a minute, then try again."
  }
  if (PASSKEY_CANCELLED.has(code)) return "No passkey was used. Try again."
  if (status === 0) {
    return "The server could not be reached. Check your connection and try again."
  }
  return MESSAGES[code] ?? "Something went wrong on our side. Try again."
}

export function problemFrom(failure: Failure): Problem {
  return { message: describe(failure), code: failure.code }
}

/** Waits for a call of the auth client. A broken connection is a problem too. */
export async function ask<T>(
  call: Promise<Answer<T>>
): Promise<
  { data: NonNullable<T>; problem: null } | { data: null; problem: Problem }
> {
  try {
    const { data, error } = await call
    if (error) {
      const { code, status = 0 } = error
      return { data: null, problem: problemFrom({ code, status }) }
    }
    return { data: data as NonNullable<T>, problem: null }
  } catch {
    return { data: null, problem: problemFrom({ status: 0 }) }
  }
}

/** The server wants a newer sign-in, or the session ended. */
export function needsSignIn({ code }: Problem) {
  return code === "SESSION_NOT_FRESH" || code === "UNAUTHORIZED"
}

/** The sign-up check of Cloudflare Turnstile did not pass. */
export function isCaptchaProblem({ code }: Problem) {
  return code !== undefined && CAPTCHA.has(code)
}
