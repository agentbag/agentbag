import { join } from "node:path"
import { HOOK_SCRIPT_NAME, hookScriptOf, RUN_HOOK } from "@agentbag/contract"
import { writeInside } from "../disk.ts"
import type { JsonObject } from "../json-edit.ts"
import type { Place } from "./types.ts"

/*
 * A hook of the bag that says `agentbag run-hook <script>` runs that script with
 * the Node that runs this tool. Claude Code and Copilot start Node themselves.
 * The others have a shell in between and get the path of a small file in
 * `~/.agentbag/bin`, which names Node and is written again with every setup and
 * sync. So their line stays the same when Node moves, and Codex, which asks
 * again for every line that changes, does not ask.
 */

const NAME = "run-hook"
const PROGRAM = "agentbag.mjs"
/** What `cmd` or PowerShell reads as more than a letter, also inside quotes. */
const SPECIAL = /[&^%$`"\u201c-\u201e]/

const IN_CMD =
  /^\S+\\cmd\.exe \/d \/c "[^"]+\\\.agentbag\\bin\\run-hook\.cmd" (\S+) \S+$/i
const IN_SH =
  /^\/bin\/sh '(?:[^']|'\\'')+\/\.agentbag\/bin\/run-hook' (\S+) \S+$/
const OUR_PROGRAM = /[\\/]\.agentbag[\\/]bin[\\/]agentbag\.mjs$/
const NODE = /(?:^|[\\/])node(?:js)?(?:\.exe)?$/i

/**
 * Why no hook can be written for this agent here. Those that start a program
 * through a shell have no line that means the same to `cmd` and PowerShell with
 * such a character in it: after a `&`, `cmd` runs what a repository has there.
 */
export function shellRefusal({ io, home }: Place, agent: string) {
  if (agent === "claude" || agent === "copilot") return null
  return io.platform === "win32" && SPECIAL.test(home.state)
    ? `needs a home folder without special characters in its path, and this one is ${home.root}`
    : null
}

/**
 * How an agent's settings say that a script of the bag runs, or why they cannot.
 * `null` for any other command.
 */
export function startOf(
  place: Place,
  agent: string,
  command: string
): JsonObject | string | null {
  const { io, home } = place
  const script = hookScriptOf(command)
  if (!script) return null
  const args = [join(home.state, "bin", PROGRAM), NAME, script, agent]
  if (agent === "claude") return { command: io.node, args }
  if (agent === "copilot") return { exec: io.node, args }
  const why = shellRefusal(place, agent)
  if (why) return why
  if (io.platform !== "win32") {
    const file = quote(join(home.state, "bin", NAME))
    return { command: `/bin/sh ${file} ${script} ${agent}` }
  }
  const file = join(home.state, "bin", `${NAME}.cmd`)
  return {
    command: `${commandShell(io.env)} /d /c "${file}" ${script} ${agent}`,
  }
}

/**
 * A handler that `startOf` made, with the bag's command in the place of ours.
 * Any other stays as it is, also one of ours that the user has added to.
 */
export function withBagCommand(handler: JsonObject): JsonObject {
  const { command, exec, args, ...rest } = handler
  const script = scriptIn(command, exec, args)
  return script ? { ...rest, command: `${RUN_HOOK} ${script}` } : handler
}

function scriptIn(command: unknown, exec: unknown, args: unknown) {
  let script: unknown
  if (Array.isArray(args)) {
    const [program, name] = args
    const node = command ?? exec
    if (
      args.length === 4 &&
      typeof node === "string" &&
      (command === undefined || exec === undefined) &&
      NODE.test(node) &&
      OUR_PROGRAM.test(String(program)) &&
      name === NAME
    )
      script = args[2]
  } else if (typeof command === "string" && exec === undefined)
    script = (IN_CMD.exec(command) ?? IN_SH.exec(command))?.[1]
  return typeof script === "string" && HOOK_SCRIPT_NAME.test(script)
    ? script
    : null
}

export async function installRunner({ io, home }: Place): Promise<void> {
  const program = join(home.state, "bin", PROGRAM)
  const [name, text] =
    io.platform === "win32"
      ? [`${NAME}.cmd`, windowsLauncher(io.node, `${NAME} %*`)]
      : [
          NAME,
          `#!/bin/sh\nexec ${quote(io.node)} ${quote(program)} ${NAME} "$@"\n`,
        ]
  await writeInside(home.state, `bin/${name}`, Buffer.from(text))
}

/** A `.cmd` file that starts the copy of the tool next to it. */
export function windowsLauncher(node: string, words: string): string {
  const program = node.replaceAll("%", "%%")
  const lines = [
    // `cmd` reads other letters than these in an old encoding.
    ...(/^[ -~]*$/.test(program)
      ? []
      : ["@%SystemRoot%\\System32\\chcp.com 65001 >nul"]),
    `@"${program}" "%~dp0agentbag.mjs" ${words}`,
  ]
  return `${lines.join("\r\n")}\r\n`
}

export const commandShell = (env: Record<string, string | undefined>) =>
  `${env.SystemRoot ?? "C:\\Windows"}\\System32\\cmd.exe`

/** For a POSIX shell. */
export function quote(path: string): string {
  return `'${path.replaceAll("'", "'\\''")}'`
}
