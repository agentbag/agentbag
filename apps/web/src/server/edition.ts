import { DEFAULT_EDITION } from "./default-edition.ts"

/**
 * `cloud` is agentbag.dev: plans, billing, premium packs and the public pages.
 * `selfhosted` is somebody's own server: every account has the full limits, and
 * none of those four are there.
 */
export const EDITIONS = ["cloud", "selfhosted"] as const
export type Edition = (typeof EDITIONS)[number]

/** For the programs that run without the server's settings. */
export function isSelfHosted(environment: NodeJS.ProcessEnv) {
  return (environment.AGENTBAG_EDITION || DEFAULT_EDITION) === "selfhosted"
}
