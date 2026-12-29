// A throwaway PostgreSQL cluster in .pgdata/ for development and tests. A git
// worktree uses the main checkout's cluster, with a test database of its own.
// Needs the PostgreSQL 18 programs (initdb, pg_ctl, psql, createdb) on PATH.
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { mainRoot, testDatabaseName } from "../apps/web/test-checkout.ts"

const MAJOR = "18"
const HOST = "127.0.0.1"
const PORT = "54329"
const USER = "postgres"
const DATABASES = [
  ...new Set(["agentbag_dev", "agentbag_test", testDatabaseName]),
]

const dataDir = join(mainRoot, ".pgdata")
const logFile = join(dataDir, "server.log")
const connection = ["-h", HOST, "-p", PORT, "-U", USER]

// PGPORT, PGDATA and the like would point these programs at another server.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^PG/i.test(name))
)

function fail(message) {
  console.error(message)
  process.exit(1)
}

function run(program, args, stdio = "pipe") {
  const result = spawnSync(program, args, { env, stdio, encoding: "utf8" })
  if (result.error?.code === "ENOENT") {
    fail(`${program} not found. Put PostgreSQL ${MAJOR}'s bin folder on PATH.`)
  }
  if (result.error) throw result.error
  return result
}

function mustRun(program, args) {
  const result = run(program, args)
  if (result.status !== 0) {
    fail(`${program} failed:\n${result.stdout}${result.stderr}`)
  }
  return result.stdout
}

function clusterExists() {
  return existsSync(join(dataDir, "PG_VERSION"))
}

function isRunning() {
  return (
    clusterExists() && run("pg_ctl", ["status", "-D", dataDir]).status === 0
  )
}

function createCluster() {
  const version = mustRun("initdb", ["--version"])
  if (!version.includes(` ${MAJOR}.`)) {
    fail(`PostgreSQL ${MAJOR} is required, found: ${version.trim()}`)
  }
  mustRun("initdb", [
    ...["-D", dataDir, "-U", USER, "--auth=trust", "--data-checksums"],
    ...["--encoding=UTF8", "--locale=C"],
    ...["--locale-provider=builtin", "--builtin-locale=C.UTF-8"],
  ])
}

function start() {
  if (!clusterExists()) createCluster()

  const version = readFileSync(join(dataDir, "PG_VERSION"), "utf8").trim()
  if (version !== MAJOR) {
    fail(`.pgdata is from PostgreSQL ${version}. Run "pnpm db:reset".`)
  }

  if (!isRunning()) {
    const options = `-p ${PORT} -c listen_addresses=${HOST} -c unix_socket_directories=`
    // The server inherits these handles: a pipe would keep this script waiting.
    const { status } = run(
      "pg_ctl",
      ["start", "-w", "-D", dataDir, "-l", logFile, "-o", options],
      "ignore"
    )
    if (status !== 0) {
      fail(`PostgreSQL did not start on ${HOST}:${PORT}. See ${logFile}`)
    }
  }

  const query = "select datname from pg_database"
  const existing = mustRun("psql", [
    ...connection,
    ...["-d", "postgres", "-XAtc", query],
  ]).split(/\r?\n/)
  for (const name of DATABASES) {
    if (!existing.includes(name)) mustRun("createdb", [...connection, name])
  }
  status()
}

function stop() {
  if (isRunning()) {
    mustRun("pg_ctl", ["stop", "-w", "-D", dataDir, "-m", "fast"])
  }
  status()
}

function reset() {
  stop()
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 })
  start()
}

function status() {
  if (isRunning()) {
    for (const name of DATABASES) {
      console.log(`running  postgres://${USER}@${HOST}:${PORT}/${name}`)
    }
  } else {
    console.log("stopped")
  }
}

const commands = { start, stop, status, reset }
const command = process.argv[2]
if (!Object.hasOwn(commands, command)) {
  fail("Usage: node scripts/dev-db.mjs start|stop|status|reset")
}
commands[command]()
