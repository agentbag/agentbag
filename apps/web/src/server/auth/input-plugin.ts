import type { BetterAuthPlugin } from "better-auth"
import { APIError, createAuthMiddleware } from "better-auth/api"

/** The longest address mail can be sent to. */
const LONGEST = { email: 254, name: 100, image: 2_048 }

/** Better Auth takes texts of any length. These end up in the database. */
export const inputPlugin = () =>
  ({
    id: "input",
    hooks: {
      before: [
        {
          matcher: ({ body }) => Boolean(body),
          handler: createAuthMiddleware(async ({ body }) => {
            for (const [field, longest] of Object.entries(LONGEST)) {
              const value: unknown = body[field]
              if (typeof value !== "string") continue
              if (value.length > longest || /\p{Cc}/u.test(value)) {
                throw new APIError("BAD_REQUEST", {
                  code: "INVALID_INPUT",
                  message: `The ${field} is too long or has control characters`,
                })
              }
            }
          }),
        },
        {
          // Sends the token on to an address in the request. Our mails link to
          // our pages directly.
          matcher: ({ path }) => path === "/reset-password/:token",
          handler: createAuthMiddleware(async () => {
            throw new APIError("NOT_FOUND")
          }),
        },
      ],
    },
  }) satisfies BetterAuthPlugin
