import { describe, expect, test } from "vitest"
import type { z } from "zod"
import * as api from "../src/api.ts"
import {
  API_EXAMPLES,
  BAG_PARTS,
  findPathCollisions,
  isTombstone,
  isUnknownEntry,
  MAX_PUSH_CHANGES,
} from "../src/index.ts"

const schemas = Object.entries(api)
  .filter(([name]) => /(Request|Response|Params)$/.test(name))
  .map(
    ([name, schema]) =>
      [name as keyof typeof API_EXAMPLES, schema as z.ZodType] as const
  )
const requests = schemas.filter(([name]) => !name.endsWith("Response"))
const responses = schemas.filter(([name]) => name.endsWith("Response"))

test("there is a request and a response for each of the 19 routes", () => {
  const names = (list: typeof schemas, end: string) =>
    list
      .map(([name]) => name as string)
      .filter((name) => name.endsWith(end))
      .map((name) => name.slice(0, -end.length))
      .sort()
  const routes = names(requests, "Request")
  expect(routes).toHaveLength(19)
  expect(names(responses, "Response")).toEqual(routes)
})

test.each(schemas)("%s parses its own example unchanged", (name, schema) => {
  expect(Object.keys(API_EXAMPLES)).toContain(name)
  expect(schema.parse(API_EXAMPLES[name])).toEqual(API_EXAMPLES[name])
})

test.each(requests.filter(([name]) => name !== "PutBlobRequest"))(
  "%s refuses an unknown key",
  (name, schema) => {
    const example = API_EXAMPLES[name] as object
    expect(schema.safeParse({ ...example, extra: 1 }).success).toBe(false)
  }
)

test("a push refuses unknown keys inside machine and changes too", () => {
  const code = API_EXAMPLES.DeviceCodeRequest
  expect(
    api.DeviceCodeRequest.safeParse({
      ...code,
      machine: { ...code.machine, extra: 1 },
    }).success
  ).toBe(false)
  const push = API_EXAMPLES.PushVersionRequest
  expect(
    api.PushVersionRequest.safeParse({
      ...push,
      changes: [{ ...push.changes[0], extra: 1 }],
    }).success
  ).toBe(false)
})

/** Adds an unknown key to every object, as a later server may. */
function fromTheFuture(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(fromTheFuture)
  if (value === null || typeof value !== "object") return value
  const entries = Object.entries(value).map(
    ([key, inner]) => [key, fromTheFuture(inner)] as const
  )
  return { ...Object.fromEntries(entries), __later: "x" }
}

describe("a response from a later server still parses", () => {
  test.each(
    responses.filter(
      ([name]) =>
        // A map of paths has no room for an extra key; see the next test.
        name !== "ResolvedBagResponse" && API_EXAMPLES[name] !== undefined
    )
  )("%s with unknown keys", (name, schema) => {
    expect(schema.parse(fromTheFuture(API_EXAMPLES[name]))).toEqual(
      API_EXAMPLES[name]
    )
  })

  test("with an unknown agent among the skill updates, or without them", () => {
    const { skillUpdates, ...older } = API_EXAMPLES.MeResponse
    expect(api.MeResponse.parse(older)).toEqual(older)
    const me = { ...older, skillUpdates: { ...skillUpdates, agents: ["new"] } }
    expect(api.MeResponse.parse(me).skillUpdates?.agents).toEqual(["new"])
  })

  test("with an unknown part of the bag, or from before the parts", () => {
    const { machine, ...me } = API_EXAMPLES.MeResponse
    const parse = (partsOff?: string[]) =>
      api.MeResponse.parse({ ...me, machine: { ...machine, partsOff } }).machine
        .partsOff
    expect(parse(["memory", "commands"])).toEqual(["memory", "commands"])
    expect(parse()).toBeUndefined()
  })

  test("with an unknown plan", () => {
    const me = { ...API_EXAMPLES.MeResponse, plan: "team" }
    expect(api.MeResponse.parse(me).plan).toBe("team")
  })

  test("with an unknown file root, source and pack", () => {
    const resolved = API_EXAMPLES.ResolvedBagResponse
    const entry = { sha256: "a".repeat(64), size: 1, mode: "later" }
    const parsed = api.ResolvedBagResponse.parse({
      ...resolved,
      later: true,
      own: { ...resolved.own, "agents/reviewer.md": entry },
      files: {
        ...resolved.files,
        "agents/reviewer.md": { ...entry, source: "somewhere" },
      },
    })
    expect(parsed.files["agents/reviewer.md"]).toEqual({
      sha256: "a".repeat(64),
      size: 1,
      source: "somewhere",
    })
    expect(parsed).not.toHaveProperty("later")
  })

  test("with an unknown version kind and conflict winner", () => {
    const [version] = API_EXAMPLES.ListVersionsResponse.versions
    const parsed = api.ListVersionsResponse.parse({
      versions: [
        {
          ...version,
          kind: "merge",
          conflicts: [
            { path: "a/b", winner: "both", kept: null, replaced: null },
          ],
        },
      ],
    })
    expect(parsed.versions[0]?.kind).toBe("merge")
    expect(parsed.versions[0]?.conflicts[0]?.winner).toBe("both")
  })

  test("with an executable bit that is false", () => {
    const resolved = API_EXAMPLES.ResolvedBagResponse
    const entry = { sha256: "a".repeat(64), size: 1, exec: false }
    const parsed = api.ResolvedBagResponse.parse({
      ...resolved,
      own: { "a/b": entry },
      files: { "a/b": { ...entry, source: "own" } },
    })
    const read = { sha256: "a".repeat(64), size: 1 }
    expect(parsed.own["a/b"]).toStrictEqual(read)
    expect(parsed.files["a/b"]).toStrictEqual({ ...read, source: "own" })
  })

  test("with an entry of an unknown kind, which is no file and no delete", () => {
    const resolved = API_EXAMPLES.ResolvedBagResponse
    const link = { link: "skills/a/SKILL.md", source: "own" }
    const parsed = api.ResolvedBagResponse.parse({
      ...resolved,
      own: { ...resolved.own, "a/link": link },
      files: { ...resolved.files, "a/link": link },
    })
    for (const entries of [parsed.own, parsed.files]) {
      const known = Object.values(entries).filter((e) => !isUnknownEntry(e))
      expect(known).toHaveLength(2)
      const entry = entries["a/link"]
      expect(entry && isUnknownEntry(entry)).toBe(true)
      expect(entry && isTombstone(entry)).toBe(false)
    }

    const [version] = API_EXAMPLES.ListVersionsResponse.versions
    const conflict = { ...version?.conflicts[0], kept: link }
    const { versions } = api.ListVersionsResponse.parse({
      versions: [{ ...version, conflicts: [conflict] }],
    })
    const kept = versions[0]?.conflicts[0]?.kept
    expect(kept && isUnknownEntry(kept)).toBe(true)
  })

  test("with no limit where there is one today", () => {
    const me = API_EXAMPLES.MeResponse
    const limits = Object.fromEntries(
      Object.keys(me.limits).map((name) => [name, null])
    )
    expect(Object.keys(limits)).toHaveLength(7)
    expect(api.MeResponse.parse({ ...me, limits }).limits).toEqual(limits)
  })

  test("with a body where there is none today", () => {
    for (const schema of [api.LogoutResponse, api.PutBlobResponse])
      for (const body of [undefined, null, "", "ok", { ok: true }, []])
        expect(schema.parse(body)).toBeUndefined()
  })

  test("with an unknown error code", () => {
    const body = {
      error: { code: "teapot", message: "No.", retry: 1 },
      later: true,
    }
    expect(api.ApiError.parse(body)).toEqual({
      error: { code: "teapot", message: "No." },
    })
  })
})

test("every known error code parses, with its details kept", () => {
  for (const code of api.ERROR_CODES) {
    const body = { error: { code, message: "x", details: { missing: [] } } }
    expect(api.ApiError.parse(body)).toEqual(body)
  }
})

describe("requests refuse", () => {
  const sha = "a".repeat(64)

  test("more blobs than one batch", () => {
    const list = (n: number) => ({ sha256: Array(n).fill(sha) })
    expect(api.MissingBlobsRequest.safeParse(list(500)).success).toBe(true)
    expect(api.MissingBlobsRequest.safeParse(list(501)).success).toBe(false)
    expect(api.FetchBlobsRequest.safeParse(list(50)).success).toBe(true)
    expect(api.FetchBlobsRequest.safeParse(list(51)).success).toBe(false)
  })

  test("a push that names one path twice, or an unsafe one", () => {
    const push = { ...API_EXAMPLES.PushVersionRequest }
    const twice = [
      { path: "skills/a/SKILL.md", op: "delete" },
      { path: "skills/a/SKILL.md", op: "reset" },
    ]
    expect(
      api.PushVersionRequest.safeParse({ ...push, changes: twice }).success
    ).toBe(false)
    expect(
      api.PushVersionRequest.safeParse({
        ...push,
        changes: [{ path: "../x", op: "delete" }],
      }).success
    ).toBe(false)
    expect(
      api.PushVersionRequest.safeParse({
        ...push,
        changes: [{ path: "agents/new-root.md", op: "delete" }],
      }).success
    ).toBe(true)
  })

  test("a push of more changes than one version may have", () => {
    const parse = (length: number) =>
      api.PushVersionRequest.safeParse({
        ...API_EXAMPLES.PushVersionRequest,
        changes: Array.from({ length }, (_, i) => ({
          path: `a/${i}`,
          op: "delete",
        })),
      }).success
    expect(MAX_PUSH_CHANGES).toBe(4000)
    expect(parse(4000)).toBe(true)
    expect(parse(4001)).toBe(false)
  })

  test.each([
    ["nothing", "  "],
    ["65 characters", "x".repeat(65)],
    ["a control character", "a\u001b[2J"],
    ["a line end", "a\nb"],
    ["a right-to-left override", "a\u202egnp"],
    ["a direction isolate", "a\u2066b"],
    ["a direction mark", "a\u200fb"],
    ["a zero-width space", "ada\u200blaptop"],
    ["a zero-width joiner", "a\u200db"],
    ["a byte-order mark inside", "a\ufeffb"],
    ["half of a surrogate pair", "a\ud800b"],
  ])("a machine name with %s", (_, name) => {
    const { machine, ...code } = API_EXAMPLES.DeviceCodeRequest
    expect(api.UpdateMachineRequest.safeParse({ name }).success).toBe(false)
    expect(
      api.DeviceCodeRequest.safeParse({
        ...code,
        machine: { ...machine, name },
      }).success
    ).toBe(false)
  })

  test.each([
    ["a line end", "1\n0"],
    ["a right-to-left override", "1\u202e0"],
    ["a zero-width space", "1\u200b0"],
  ])("a system or tool version with %s", (_, text) => {
    const { machine, ...code } = API_EXAMPLES.DeviceCodeRequest
    for (const wrong of [{ os: text }, { cliVersion: text }]) {
      const request = { ...code, machine: { ...machine, ...wrong } }
      expect(api.DeviceCodeRequest.safeParse(request).success).toBe(false)
    }
    expect(
      api.UpdateMachineRequest.safeParse({ cliVersion: text }).success
    ).toBe(false)
  })

  test("a version number that is not a whole number from 1 up", () => {
    const { id } = API_EXAMPLES.VersionParams
    for (const seq of ["0", "-1", "1.5", "", "x"])
      expect(api.VersionParams.safeParse({ id, seq }).success).toBe(false)
    expect(api.VersionParams.parse({ id, seq: "1" })).toEqual({ id, seq: 1 })
  })

  test("a restore of replaced content without its path", () => {
    const { changeId } = API_EXAMPLES.RestoreVersionRequest
    const parse = (rest: object) =>
      api.RestoreVersionRequest.safeParse({ changeId, ...rest }).success
    expect(parse({ from: "replaced", path: "skills/a/SKILL.md" })).toBe(true)
    expect(parse({ from: "version" })).toBe(true)
    expect(parse({ from: "replaced" })).toBe(false)
    expect(parse({ from: "head", path: "skills/a/SKILL.md" })).toBe(false)
  })
})

test("a choice names one part that this server knows", () => {
  const parse = (part: string) =>
    api.UpdateMachineRequest.safeParse({ partChoice: { part, on: true } })
      .success
  for (const part of BAG_PARTS) expect(parse(part)).toBe(true)
  expect(parse("commands")).toBe(false)
})

test("a machine name may be in any language, up to 64 characters", () => {
  for (const name of ["Ada's laptop", "حاسوب آدا", "工作站 1", "x".repeat(64)])
    expect(api.UpdateMachineRequest.parse({ name })).toEqual({ name })
})

test("a restore takes the version itself unless told otherwise", () => {
  const { changeId } = API_EXAMPLES.RestoreVersionRequest
  expect(api.RestoreVersionRequest.parse({ changeId })).toEqual({
    changeId,
    from: "version",
  })
})

test("the details of a path collision are what findPathCollisions finds", () => {
  const collisions = findPathCollisions(["a/B", "a/b", "c", "c/d"])
  expect(collisions).toHaveLength(2)
  expect(api.PathCollisionDetails.parse({ collisions })).toEqual({ collisions })
  const later = { collisions: [{ kind: "later", paths: ["a"], hint: "x" }] }
  expect(api.PathCollisionDetails.parse(later)).toEqual({
    collisions: [{ kind: "later", paths: ["a"] }],
  })
  for (const code of ["hash_mismatch", "storage_full", "path_collision"])
    expect(api.ERROR_CODES).toContain(code)
})

test("the versions query reads numbers from the address and fills the limit", () => {
  expect(api.ListVersionsRequest.parse({ before: "12", limit: "20" })).toEqual({
    before: 12,
    limit: 20,
  })
  expect(api.ListVersionsRequest.parse({})).toEqual({ limit: 50 })
  for (const bad of [{ before: "" }, { limit: "0" }, { limit: "101" }])
    expect(api.ListVersionsRequest.safeParse(bad).success).toBe(false)
})

test("a fault of the server has a known code", () => {
  expect(api.ERROR_CODES).toContain("internal")
})

test("a version number fits the server's column", () => {
  const { changeId } = API_EXAMPLES.PushVersionRequest
  const { id } = API_EXAMPLES.BagParams
  const [largest, over] = [2_147_483_647, 2_147_483_648]
  const accepts = (number: number) => [
    api.PushVersionRequest.safeParse({ changeId, changes: [], baseSeq: number })
      .success,
    api.ListVersionsRequest.safeParse({ before: `${number}` }).success,
    api.VersionParams.safeParse({ id, seq: `${number}` }).success,
  ]
  expect(accepts(largest)).toEqual([true, true, true])
  expect(accepts(over)).toEqual([false, false, false])
})

test("the files left out of a resolved bag may be missing or of a later kind", () => {
  const { skipped, ...older } = API_EXAMPLES.ResolvedBagResponse
  expect(api.ResolvedBagResponse.parse(older)).toEqual(older)
  const later = [{ ...skipped[0], reason: "later", hint: "x" }]
  expect(
    api.ResolvedBagResponse.parse({ ...older, skipped: later }).skipped
  ).toEqual([{ ...skipped[0], reason: "later" }])
})

describe("skill updates", () => {
  const refuses = (body: object) =>
    expect(api.UpdateSkillUpdatesRequest.safeParse(body).success).toBe(false)

  test("each field of the setting may be sent alone", () => {
    for (const body of [{ enabled: true }, { agents: [] }, { dailyCap: 10 }])
      expect(api.UpdateSkillUpdatesRequest.parse(body)).toEqual(body)
  })

  test("a run count outside 1 to 10 and an unknown agent are refused", () => {
    refuses({ dailyCap: 0 })
    refuses({ dailyCap: 11 })
    refuses({ dailyCap: 1.5 })
    refuses({ agents: ["other"] })
    refuses({ agents: ["codex", "codex"] })
  })

  test("a push may say that an agent made it, and nothing else", () => {
    const { changes, ...rest } = API_EXAMPLES.PushVersionRequest
    const push = { ...rest, changes }
    expect(api.PushVersionRequest.parse(push).kind).toBeUndefined()
    const byAgent = { ...push, kind: "agent" }
    expect(api.PushVersionRequest.parse(byAgent).kind).toBe("agent")
    for (const kind of ["sync", "undo", "pack", "web"])
      expect(api.PushVersionRequest.safeParse({ ...push, kind }).success).toBe(
        false
      )
  })
})
