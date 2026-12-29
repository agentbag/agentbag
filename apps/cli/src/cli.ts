import { parseArgs } from "node:util"
import { CLI_NAME, PRODUCT_NAME } from "@agentbag/contract"
import { agentsCommand } from "./commands/agents.ts"
import { packCommand, undoCommand } from "./commands/bag.ts"
import { doctorCommand } from "./commands/doctor.ts"
import { hookCommand } from "./commands/hook.ts"
import { loginCommand, logoutCommand } from "./commands/login.ts"
import { partsCommand } from "./commands/parts.ts"
import { runHookCommand } from "./commands/run-hook.ts"
import { setupCommand } from "./commands/setup.ts"
import { printNotice, skillUpdatesCommand } from "./commands/skill-updates.ts"
import { statusCommand } from "./commands/status.ts"
import { explain, syncCommand } from "./commands/sync.ts"
import { uninstallCommand } from "./commands/uninstall.ts"
import { resolveHome } from "./home.ts"
import { type Io, UserError } from "./io.ts"
import { State } from "./state.ts"

const HELP = `${PRODUCT_NAME}: your coding agents' setup on every machine

  ${CLI_NAME} setup [--bag <name>] [--memory | --no-memory]
        [--plugins | --no-plugins] [--yes]
                       sign in, show what will sync, and start
  ${CLI_NAME} status       what is synced and what is not
  ${CLI_NAME} sync         send changes, then receive
  ${CLI_NAME} push | pull  only one of the two
  ${CLI_NAME} agents on <name> | off <name> | list
                       which agents of this machine the bag goes into
  ${CLI_NAME} parts on <part> | off <part> | list
                       what of the bag this machine syncs: skills,
                       instructions, mcp, hooks, memory, plugins
  ${CLI_NAME} pack add <name> | remove <name> | list
  ${CLI_NAME} undo         take back the last change of the bag
  ${CLI_NAME} skill-updates on | off | status | undo
                       your agent improves your skills after a session
                       (on agentbag.dev it is part of Pro)
  ${CLI_NAME} doctor       look for problems
  ${CLI_NAME} login | logout
  ${CLI_NAME} uninstall    take everything off this machine

  --server <address>   another server, for setup and login`

type Options = {
  bag?: string | undefined
  yes?: boolean | undefined
  memory?: boolean | undefined
  "no-memory"?: boolean | undefined
  plugins?: boolean | undefined
  "no-plugins"?: boolean | undefined
  server?: string | undefined
}

/** The options that each command takes. */
const COMMANDS: Record<
  string,
  {
    options?: (keyof Options)[]
    maxArgs?: number
    run: (io: Io, args: string[], options: Options) => Promise<number>
  }
> = {
  setup: {
    options: [
      "bag",
      "yes",
      "memory",
      "no-memory",
      "plugins",
      "no-plugins",
      "server",
    ],
    run: (io, _, options) => setupCommand(io, options),
  },
  login: {
    options: ["server"],
    run: (io, _, { server }) => loginCommand(io, server),
  },
  logout: { run: logoutCommand },
  status: { run: statusCommand },
  sync: { run: (io) => syncCommand(io, "sync") },
  push: { run: (io) => syncCommand(io, "push") },
  pull: { run: (io) => syncCommand(io, "pull") },
  agents: { maxArgs: 2, run: agentsCommand },
  parts: { maxArgs: 2, run: partsCommand },
  pack: { maxArgs: 2, run: packCommand },
  undo: { run: undoCommand },
  "skill-updates": { maxArgs: 1, run: skillUpdatesCommand },
  doctor: { run: doctorCommand },
  uninstall: { run: uninstallCommand },
  hook: { maxArgs: 1, run: (io, [name]) => hookCommand(io, name) },
  "run-hook": { maxArgs: 2, run: runHookCommand },
}

export async function main(io: Io, argv: string[]): Promise<number> {
  try {
    const { values, positionals } = parse(argv)
    const { help, version, ...options } = values
    const [name, ...args] = positionals
    if (version) {
      io.out(`${CLI_NAME} ${io.version}`)
      return 0
    }
    if (help || name === undefined) {
      io.out(HELP)
      return 0
    }
    const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined
    if (!command)
      throw new UserError(`Unknown command. Run: ${CLI_NAME} --help`)
    const allowed: string[] = command.options ?? []
    const wrong = Object.keys(options).find((key) => !allowed.includes(key))
    if (wrong) throw new UserError(`${name} does not take --${wrong}.`)
    if (args.length > (command.maxArgs ?? 0))
      throw new UserError(`${name} takes no such argument.`)
    // An agent reads what a hook prints.
    const isHook = name === "hook" || name === "run-hook"
    const isItsUndo = name === "skill-updates" && args[0] === "undo"
    if (!isHook && !isItsUndo)
      await printNotice(io, new State(resolveHome(io).state))
    return await command.run(io, args, options)
  } catch (error) {
    io.err(explain(error))
    return 1
  }
}

function parse(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        bag: { type: "string" },
        yes: { type: "boolean", short: "y" },
        memory: { type: "boolean" },
        "no-memory": { type: "boolean" },
        plugins: { type: "boolean" },
        "no-plugins": { type: "boolean" },
        server: { type: "string" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    })
  } catch {
    throw new UserError(`Unknown option. Run: ${CLI_NAME} --help`)
  }
}
