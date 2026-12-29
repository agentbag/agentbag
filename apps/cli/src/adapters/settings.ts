import { createHash } from "node:crypto"
import * as fs from "node:fs/promises"
import { basename, dirname, join, relative } from "node:path"
import { type Agent, canonicalJson } from "@agentbag/contract"
import { isFolder, lookAt, Refused, readIfThere, writeInside } from "../disk.ts"
import type { Place, Scan } from "./types.ts"

/** A file of an agent that we share with it and with the user. */
export type SettingsFile = {
  agent: Agent
  path: string
  /** The folder it has to stay in, when that is not its own folder. */
  base?: string
  /** A folder that the agent makes while it writes the file itself. */
  lock?: string
}

/** The text of a file, `null` when there is none. */
export async function readText(path: string): Promise<string | null> {
  if ((await lookAt(path))?.isSymbolicLink()) throw new Refused("is a link")
  const bytes = await readIfThere(path)
  return bytes && decode(bytes)
}

export function decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes
    )
  } catch {
    throw new Refused("is not UTF-8 text")
  }
}

class ChangedMeanwhile extends Error {}

/**
 * Changes a shared file. The file as it was before our first change is kept in
 * the backup folder. When the agent writes the file at the same moment, the
 * change is made again on the new text.
 */
export async function editText(
  place: Place,
  { agent, path, base = dirname(path), lock }: SettingsFile,
  change: (text: string) => string
): Promise<void> {
  const release = lock ? await takeAgentLock(lock) : undefined
  try {
    for (let attempt = 1; ; attempt++) {
      const before = await readText(path)
      const after = change(before ?? "")
      if (after === (before ?? "")) return
      await keepBackup(place, agent, path)
      try {
        const name = relative(base, path).replaceAll("\\", "/")
        await writeInside(base, name, Buffer.from(after), {
          isPrivate: true,
          check: async () => {
            if ((await readText(path)) !== before) throw new ChangedMeanwhile()
          },
        })
        return
      } catch (error) {
        if (!(error instanceof ChangedMeanwhile)) throw error
        if (attempt === 5) throw new Refused("is being changed by its agent")
      }
    }
  } finally {
    await release?.()
  }
}

/** Claude Code guards its settings with a folder, which is stale after 10 s. */
async function takeAgentLock(folder: string): Promise<() => Promise<void>> {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      await fs.mkdir(folder)
      return () => fs.rmdir(folder).catch(() => {})
    } catch (error) {
      if (!(await isFolder(dirname(folder)))) throw error
      const stats = await lookAt(folder)
      if (stats && Date.now() - stats.mtimeMs > 10_000)
        await fs.rmdir(folder).catch(() => {})
      else await new Promise((done) => setTimeout(done, 50))
    }
  }
  throw new Refused("is being changed by its agent")
}

async function keepBackup(
  place: Place,
  agent: Agent,
  path: string
): Promise<void> {
  const { ledger, state } = place
  const old = ledger.backups[path]
  if (old === null || (await state.hasBackup(old))) return
  const bytes = await readIfThere(path)
  if (bytes) {
    // Another folder of the same agent has a file with the same name.
    const folder = createHash("sha256").update(dirname(path)).digest("hex")
    const name = `backup/${agent}/${folder.slice(0, 8)}/${basename(path)}`
    await writeInside(state.folder, name, bytes, { isPrivate: true })
    ledger.backups[path] = name
  } else ledger.backups[path] = null
  await state.saveLedger(ledger)
}

/**
 * Keeps the file as it is now, next to the first copy. `uninstall` does not put
 * it back: it is for the user.
 */
export async function keepCopy(
  { state }: Place,
  { agent, path }: SettingsFile
): Promise<void> {
  const bytes = await readIfThere(path)
  if (!bytes) return
  const folder = createHash("sha256").update(path).update(bytes).digest("hex")
  const name = `backup/${agent}/${folder.slice(0, 8)}/${basename(path)}`
  await writeInside(state.folder, name, bytes, { isPrivate: true })
}

/** `null` when there was no file, `undefined` when nothing is known. */
export async function readBackup(
  place: Place,
  path: string
): Promise<Uint8Array | null | undefined> {
  const name = place.ledger.backups[path]
  if (name === undefined) return undefined
  if (name === null) return null
  // Without the file, an earlier uninstall has put it back already.
  return (
    (await readIfThere(join(place.state.folder, ...name.split("/")))) ??
    undefined
  )
}

export function hashOf(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex")
}

/** A scan of a file that is missing, or that we do not touch. */
export function nothingFound(label = "", why?: string): Scan {
  return {
    identity: null,
    isThere: false,
    found: new Map(),
    isUnclear: () => false,
    notes: why ? [{ kind: "skipped", what: label, why }] : [],
    ...(why ? { unread: { file: label, why } } : {}),
  }
}
