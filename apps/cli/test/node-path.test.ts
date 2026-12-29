import { expect, test } from "vitest"
import { lastingNode } from "../src/node-path.ts"

test("the hooks start the Node of Homebrew by the link that stays", () => {
  const there = () => true
  expect(lastingNode("/opt/homebrew/Cellar/node/26.15.1/bin/node", there)).toBe(
    "/opt/homebrew/opt/node/bin/node"
  )
  expect(
    lastingNode("/usr/local/Cellar/node@24/24.24.0_1/bin/node", there)
  ).toBe("/usr/local/opt/node@24/bin/node")
})

test("any other Node keeps its path", () => {
  const cellar = "/opt/homebrew/Cellar/node/26.15.1/bin/node"
  expect(lastingNode(cellar, () => false)).toBe(cellar)
  for (const path of ["/usr/bin/node", "C:\\Program Files\\nodejs\\node.exe"])
    expect(lastingNode(path, () => true)).toBe(path)
})
