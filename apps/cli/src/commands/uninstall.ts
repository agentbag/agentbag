import { join } from "node:path"
import { CLI_NAME } from "@agentbag/contract"
import { clean, type Io } from "../io.ts"
import { open, withLock } from "../open.ts"
import { beginUninstall, takeAllBack } from "../uninstall.ts"
import { endCredential } from "./login.ts"

export async function uninstallCommand(io: Io): Promise<number> {
  let isDone = true
  await withLock(io, async (lock) => {
    const opened = await open(io)
    const { state } = opened.place
    const ledger = await beginUninstall(opened.place, opened.config)
    const place = { ...opened.place, ledger }
    // Also when something is left, after which our folder stays.
    await state.removeSkillUpdates()
    const taken = await takeAllBack(place)
    const { left } = taken
    isDone = taken.isDone
    if (opened.credential) await endCredential(io, opened)
    if (left.length === 0) {
      const kept = await state.removeAll()
      io.out("Uninstalled. Your bag stays in your account.")
      const backups = join(state.folder, "backup")
      const scripts = kept.filter((path) => !path.startsWith(backups))
      if (scripts.length > 0) io.out("Your own files stay:")
      for (const path of scripts) io.out(`  ${clean(path)}`)
      if (scripts.length < kept.length)
        io.out(`Copies that were not put back are in ${backups}.`)
      return
    }
    // What is still to take back stays on record, for the next try.
    if (isDone) await state.removeConfig()
    await lock.release()
    io.out("Uninstalled, except for:")
    for (const line of left) io.out(`  ${clean(line)}`)
    if (!isDone)
      io.out(`Once these files can be read, run: ${CLI_NAME} uninstall`)
    io.out(
      `Copies that were not put back are in ${join(state.folder, "backup")}.`
    )
  })
  // The installer asks: a hook that is still there needs the program.
  return isDone ? 0 : 1
}
