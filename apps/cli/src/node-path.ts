import { existsSync } from "node:fs"

/**
 * The path of Node that the session hooks can keep. Homebrew has a folder for
 * each release and removes the old one at an upgrade, and next to them a link
 * that always leads to the newest.
 */
export function lastingNode(path: string, exists = existsSync): string {
  const [, prefix, formula] =
    /^(.+)\/Cellar\/(node(?:@\d+)?)\/[^/]+\/bin\/node$/.exec(path) ?? []
  if (!prefix) return path
  const link = `${prefix}/opt/${formula}/bin/node`
  return exists(link) ? link : path
}
