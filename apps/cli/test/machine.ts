import * as fs from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { afterEach } from "vitest"
import { main } from "../src/cli.ts"
import { type Io, runProgram } from "../src/io.ts"
import type { FakeServer } from "./fake-server.ts"

const folders: string[] = []

afterEach(async () => {
  for (const folder of folders.splice(0))
    await fs.rm(folder, { recursive: true, force: true, maxRetries: 5 })
})

export async function scratch(): Promise<string> {
  const folder = await fs.mkdtemp(join(tmpdir(), "agentbag-test-"))
  folders.push(folder)
  return fs.realpath(folder)
}

/** One computer: a scratch home folder and the tool in it. */
export class Machine {
  readonly home: string
  readonly server: FakeServer
  /** Other servers, by address. The rest of the web is `server`. */
  readonly others = new Map<string, FakeServer>()
  readonly env: Record<string, string>
  output: string[] = []
  errors: string[] = []
  sleeps: number[] = []
  detached: string[][] = []
  /** What the person says, also to one question. `null` when nobody is there. */
  answer: string | null | ((question: string) => string) = null
  /** What an agent hands to a session hook. */
  input = ""
  /** A shorter time than an agent really gets. */
  agentTimeoutMs: number | undefined
  /** Days that have passed. */
  days = 0
  node = process.execPath
  /** The next pull is cut off once it has written all, before it says so. */
  isCutOff = false
  #hasPulled = false

  private constructor(home: string, server: FakeServer) {
    this.home = home
    this.server = server
    this.env = { AGENTBAG_HOME: home }
    // Windows starts no program without it.
    const { SystemRoot } = process.env
    if (SystemRoot) this.env.SystemRoot = SystemRoot
  }

  static async make(
    server: FakeServer,
    agents: string[] = [".claude", ".codex", ".copilot"],
    /** The name of the home folder, for a path that is hard to quote. */
    name = ""
  ): Promise<Machine> {
    const machine = new Machine(join(await scratch(), name), server)
    for (const agent of agents)
      await fs.mkdir(join(machine.home, agent), { recursive: true })
    await fs.writeFile(join(machine.home, "tool.js"), "// the tool\n")
    return machine
  }

  /** A machine that has been set up. */
  static async setUp(
    server: FakeServer,
    files: Record<string, string> = {},
    agents?: string[]
  ): Promise<Machine> {
    const machine = await Machine.make(server, agents)
    for (const [path, text] of Object.entries(files))
      await machine.write(path, text)
    await machine.ok("setup", "--yes")
    return machine
  }

  get io(): Io {
    return {
      env: this.env,
      platform: process.platform,
      fetch: (input, init) => {
        const { origin, pathname } = new URL(String(input))
        this.#hasPulled ||= pathname.endsWith("/resolved")
        return (this.others.get(origin) ?? this.server).fetch(input, init)
      },
      out: (line) => this.output.push(line),
      err: (line) => this.errors.push(line),
      isTerminal: this.answer !== null,
      ask: async (question) => {
        this.output.push(question)
        const { answer } = this
        return typeof answer === "function" ? answer(question) : answer
      },
      sleep: async (ms) => {
        this.sleeps.push(ms)
        await new Promise((done) => setTimeout(done, 5))
      },
      now: () => {
        if (this.isCutOff && this.#hasPulled) throw new Error("cut off")
        return Date.now() + this.days * 24 * 60 * 60 * 1000
      },
      script: join(this.home, "tool.js"),
      node: this.node,
      version: "1.2.3",
      machine: { name: "ada-laptop", os: "test" },
      detach: async (args) => {
        this.detached.push(args)
        return true
      },
      input: async () => this.input,
      run: (program) =>
        runProgram({
          ...program,
          timeoutMs: this.agentTimeoutMs ?? program.timeoutMs,
        }),
    }
  }

  async run(...args: string[]): Promise<{ code: number; text: string }> {
    this.output = []
    this.errors = []
    const code = await main(this.io, args)
    return { code, text: [...this.output, ...this.errors].join("\n") }
  }

  /** A pull that ends after its last write, and before it is complete. */
  async cutPull(): Promise<void> {
    this.#hasPulled = false
    this.isCutOff = true
    const { text } = await this.run("pull")
    this.isCutOff = false
    if (!text.includes("cut off")) throw new Error(`not cut off: ${text}`)
  }

  /** Runs a command that has to succeed. */
  async ok(...args: string[]): Promise<string> {
    const { code, text } = await this.run(...args)
    if (code !== 0) throw new Error(`${args.join(" ")} failed: ${text}`)
    return text
  }

  path = (path: string) => join(this.home, ...path.split("/"))

  async write(path: string, text: string): Promise<void> {
    await fs.mkdir(dirname(this.path(path)), { recursive: true })
    await fs.writeFile(this.path(path), text)
  }

  async read(path: string): Promise<string | null> {
    return fs.readFile(this.path(path), "utf8").catch(() => null)
  }

  remove = (path: string) =>
    fs.rm(this.path(path), { recursive: true, force: true })

  json = async (path: string) => JSON.parse((await this.read(path)) ?? "null")

  /** Every file in the home folder with its content, without our own folder. */
  async snapshot(folder = this.home): Promise<Record<string, string>> {
    const files: Record<string, string> = {}
    const names = await fs.readdir(folder, {
      recursive: true,
      withFileTypes: true,
    })
    for (const name of names) {
      if (!name.isFile()) continue
      const full = join(name.parentPath, name.name)
      const path = relative(folder, full).replaceAll("\\", "/")
      if (path.startsWith(".agentbag/")) continue
      files[path] = (await fs.readFile(full)).toString("base64")
    }
    return files
  }
}

export const skill = (text: string, name = "review") =>
  `---\nname: ${name}\ndescription: Reviews code\n---\n${text}\n`
