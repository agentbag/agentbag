import { spawn } from "node:child_process"
import { hostname, release } from "node:os"
import { createInterface } from "node:readline/promises"
import { version } from "../package.json"
import { lastingNode } from "./node-path.ts"

/** Everything the tool takes from its surroundings, so tests can replace it. */
export type Io = {
  env: Record<string, string | undefined>
  platform: NodeJS.Platform
  fetch: typeof fetch
  out: (line: string) => void
  err: (line: string) => void
  /** A person is there to read and to answer. */
  isTerminal: boolean
  /** Asks on the terminal. `null` when there is nobody to answer. */
  ask: (question: string) => Promise<string | null>
  sleep: (ms: number) => Promise<void>
  now: () => number
  /** The running program, copied for the session hooks. */
  script: string
  /** The full path of the Node that runs it. */
  node: string
  version: string
  machine: { name: string; os: string }
  /** Starts the tool again on its own and says whether it ended in time. */
  detach: (args: string[], cwd: string, waitMs: number) => Promise<boolean>
  /** What another program hands to this one. Does not wait longer than that. */
  input: (waitMs: number) => Promise<string>
  /** Runs another program to its end. */
  run: (program: Program) => Promise<Ended>
}

export type Program = {
  /** The full path. On Windows it may be a `.cmd` file. */
  file: string
  /** Without quotes and percent signs, which `cmd` would read as its own. */
  args: string[]
  input: string
  cwd: string
  env: Record<string, string | undefined>
  timeoutMs: number
  /** Stops it early. */
  signal: AbortSignal
}
export type Ended = "done" | "failed" | "timeout" | "stopped"

export function processIo(): Io {
  const script = process.argv[1] ?? ""
  return {
    env: process.env,
    platform: process.platform,
    fetch: (...args) => globalThis.fetch(...args),
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
    isTerminal: isTerminal(),
    ask: askTerminal,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: Date.now,
    script,
    node: lastingNode(process.execPath),
    version,
    machine: {
      name: hostname(),
      os: `${process.platform} ${release()}`,
    },
    detach: (args, cwd, waitMs) =>
      new Promise((resolve) => {
        const child = spawn(process.execPath, [script, ...args], {
          cwd,
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        })
        const timer = setTimeout(() => {
          child.unref()
          resolve(false)
        }, waitMs)
        const end = () => {
          clearTimeout(timer)
          resolve(true)
        }
        child.on("exit", end)
        child.on("error", end)
      }),
    input: readInput,
    run: runProgram,
  }
}

const MAX_INPUT = 1024 * 1024

function readInput(waitMs: number): Promise<string> {
  const { stdin } = process
  if (stdin.isTTY) return Promise.resolve("")
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    const end = () => {
      clearTimeout(timer)
      // Otherwise an input that stays open would keep this process alive.
      stdin.destroy()
      resolve(Buffer.concat(chunks).toString("utf8"))
    }
    const timer = setTimeout(end, waitMs)
    stdin.on("data", (chunk: Buffer) => {
      chunks.push(chunk)
      size += chunk.length
      if (size > MAX_INPUT) end()
    })
    stdin.on("end", end)
    stdin.on("error", end)
  })
}

/**
 * What it prints is dropped. When its time is over or it is stopped, all it
 * started ends too.
 */
export function runProgram(program: Program): Promise<Ended> {
  const { cwd, env, input, timeoutMs, signal } = program
  if (signal.aborted) return Promise.resolve("stopped")
  const isWindows = process.platform === "win32"
  const system = `${env.SystemRoot ?? "C:\\Windows"}\\System32`
  // Windows starts a `.cmd` file only through `cmd`.
  const isScript = isWindows && /\.cmd$/i.test(program.file)
  const words = [program.file, ...program.args].map((word) => `"${word}"`)
  const [file, args] = isScript
    ? [`${system}\\cmd.exe`, ["/d", "/s", "/c", `"${words.join(" ")}"`]]
    : [program.file, program.args]
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      cwd,
      env,
      // A group of its own, which can be stopped as a whole.
      detached: !isWindows,
      stdio: ["pipe", "ignore", "ignore"],
      windowsHide: true,
      windowsVerbatimArguments: isScript,
    })
    let end: Ended | null = null
    const stop = (why: Ended) => {
      if (end) return
      end = why
      if (child.pid === undefined) return
      if (isWindows)
        spawn(`${system}\\taskkill.exe`, ["/pid", `${child.pid}`, "/t", "/f"], {
          stdio: "ignore",
          windowsHide: true,
        }).on("error", () => child.kill())
      else
        try {
          process.kill(-child.pid, "SIGKILL")
        } catch {
          // It has just ended.
        }
    }
    const onAbort = () => stop("stopped")
    const timer = setTimeout(() => stop("timeout"), timeoutMs)
    signal.addEventListener("abort", onAbort)
    const finish = (how: Ended) => {
      clearTimeout(timer)
      signal.removeEventListener("abort", onAbort)
      resolve(end ?? how)
    }
    child.on("error", () => finish("failed"))
    child.on("exit", (code) => finish(code === 0 ? "done" : "failed"))
    // It may end without reading its input.
    child.stdin?.on("error", () => {})
    child.stdin?.end(input)
  })
}

const isTerminal = () =>
  process.stdin.isTTY === true && process.stdout.isTTY === true

async function askTerminal(question: string): Promise<string | null> {
  if (!isTerminal()) return null
  const terminal = createInterface({
    input: process.stdin,
    output: process.stdout,
  })
  try {
    return await terminal.question(question)
  } finally {
    terminal.close()
  }
}

/**
 * Text from the server or from a file, safe to print: without the characters
 * that move the cursor or hide what is written.
 */
export function clean(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?")
}

/** An error whose message is written for the user. */
export class UserError extends Error {}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
