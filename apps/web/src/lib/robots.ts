/** Addresses that search engines have no use for. `_app` and `_auth` hold them. */
export const PRIVATE_PATHS = [
  "/api",
  "/bag",
  "/billing",
  "/checkout-frame",
  "/device",
  "/forgot-password",
  "/machines",
  "/public-page",
  "/reset-password",
  "/security",
  "/set-password",
  "/sign-in",
  "/sign-up",
]

export const NO_INDEX = { name: "robots", content: "noindex" }
