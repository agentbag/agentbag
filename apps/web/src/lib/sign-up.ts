import { authClient } from "./auth-client"
import { ask } from "./problem"

/**
 * Asks for the mail that opens an account. The answer is the same whether the
 * address is new or known; asking again sends the mail again.
 */
export function requestAccount(email: string, captchaToken: string | null) {
  return ask(
    authClient.$fetch("/sign-up/email", {
      method: "POST",
      body: { email },
      headers: captchaToken ? { "x-captcha-response": captchaToken } : {},
    })
  )
}
