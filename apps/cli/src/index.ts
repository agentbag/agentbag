#!/usr/bin/env node
import { main } from "./cli.ts"
import { processIo } from "./io.ts"

process.exitCode = await main(processIo(), process.argv.slice(2))
