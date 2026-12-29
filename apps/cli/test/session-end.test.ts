import { spawn } from "node:child_process"
import * as fs from "node:fs/promises"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { expect, onTestFinished, test } from "vitest"
import { FakeServer } from "./fake-server.ts"
import { Machine, skill } from "./machine.ts"

const TOOL = join(import.meta.dirname, "../dist/index.js")
const REVIEW = ".claude/skills/review/SKILL.md"
/** Longer than any agent waits for this hook. */
const SLOW_MS = 4_000

/** The fake server on a port, for a tool that runs as its own process. */
async function listen(server: FakeServer): Promise<string> {
  const http = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const bytes = Buffer.concat(chunks)
    const isJson = request.headers["content-type"]?.includes("json")
    await new Promise((done) => setTimeout(done, delay.ms))
    const answer = await server.fetch(`http://fake.test${request.url}`, {
      method: request.method ?? "GET",
      headers: request.headers as Record<string, string>,
      ...(bytes.length > 0
        ? { body: isJson ? bytes.toString("utf8") : new Uint8Array(bytes) }
        : {}),
    })
    response.writeHead(answer.status, Object.fromEntries(answer.headers))
    response.end(Buffer.from(await answer.arrayBuffer()))
  })
  await new Promise<void>((done) => http.listen(0, "127.0.0.1", done))
  onTestFinished(() => void http.close())
  return `http://127.0.0.1:${(http.address() as AddressInfo).port}`
}
const delay = { ms: 0 }

test("as a process of its own, the hook is over long before the push is", async () => {
  const server = new FakeServer()
  const a = await Machine.setUp(server, { [REVIEW]: skill("one") }, [".claude"])
  const origin = await listen(server)
  for (const name of ["config.json", "credential.json"]) {
    const file = `.agentbag/${name}`
    await a.write(file, JSON.stringify({ ...(await a.json(file)), origin }))
  }
  await a.write(REVIEW, skill("two"))
  delay.ms = SLOW_MS

  const start = performance.now()
  const code = await new Promise((done) => {
    const hook = spawn(process.execPath, [TOOL, "hook", "session-end"], {
      env: { ...process.env, ...a.env },
      cwd: a.home,
      stdio: ["pipe", "ignore", "ignore"],
    })
    hook.stdin.end("{}")
    hook.on("exit", done)
  })
  expect(code).toBe(0)
  expect(performance.now() - start).toBeLessThan(SLOW_MS)
  expect(server.text("skills/review/SKILL.md")).toBe(skill("one"))

  delay.ms = 0
  await expect
    .poll(() => server.text("skills/review/SKILL.md"), { timeout: 20_000 })
    .toBe(skill("two"))
  // Until it has let go of the folder, which is removed after the test.
  const isOver = async () =>
    !(await fs.readdir(a.path(".agentbag"))).includes("lock")
  await expect.poll(isOver, { timeout: 20_000 }).toBe(true)
})
