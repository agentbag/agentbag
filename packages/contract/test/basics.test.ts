import { expect, test } from "vitest"
import manifest from "../package.json"
import {
  canonicalJson,
  DEFAULT_LIMITS,
  PLAN_LIMITS,
  PLANS,
  PRICES,
} from "../src/index.ts"

test("the package depends on zod and nothing else", () => {
  expect(Object.keys(manifest.dependencies)).toEqual(["zod"])
  expect(manifest).not.toHaveProperty("devDependencies")
  expect(manifest).not.toHaveProperty("peerDependencies")
})

test("the free plan stores what the default account limit allows", () => {
  expect(PLANS).toEqual(["free", "pro", "max"])
  expect(PLAN_LIMITS.free.maxAccountBytes).toBe(DEFAULT_LIMITS.maxAccountBytes)
  for (const { monthly, yearly } of Object.values(PRICES)) {
    expect(yearly.amount).toBeLessThan(monthly.amount * 12)
  }
})

test("max is pro without a limit on storage", () => {
  expect(PLAN_LIMITS.max).toEqual({ ...PLAN_LIMITS.pro, maxAccountBytes: null })
})

test("canonicalJson does not depend on key order", () => {
  const a = canonicalJson({ b: [{ y: 1, x: 2 }], a: { d: null, c: "é" } })
  const b = canonicalJson({ a: { c: "é", d: null }, b: [{ x: 2, y: 1 }] })
  expect(a).toBe(b)
  expect(a).toBe(
    '{\n  "a": {\n    "c": "é",\n    "d": null\n  },\n  "b": [\n    {\n      "x": 2,\n      "y": 1\n    }\n  ]\n}\n'
  )
})

test("canonicalJson keeps array order and an own __proto__ key", () => {
  expect(canonicalJson([2, 1])).toBe("[\n  2,\n  1\n]\n")
  expect(canonicalJson(JSON.parse('{"__proto__":{"a":1}}'))).toContain(
    "__proto__"
  )
})

test("canonicalJson is stable when parsed and written again", () => {
  const once = canonicalJson({ z: 1, a: { k: [true, "x"] } })
  expect(canonicalJson(JSON.parse(once))).toBe(once)
})
