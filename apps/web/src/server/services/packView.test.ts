import { randomUUID } from "node:crypto"
import { afterAll, expect, test } from "vitest"
import { client } from "../db"
import { newSlug, release, skill } from "../packs/testing"
import { endPro, goPro, newAccount, newTool } from "../testing"
import { releaseHistory } from "./packs"
import * as packView from "./packView"
import * as versions from "./versions"

afterAll(() => client.end())

const REVIEW = "skills/review/SKILL.md"
const NOTES = "skills/review/notes.md"

async function newPack(tier: "free" | "paid" = "free") {
  const slug = newSlug()
  const files = {
    [REVIEW]: skill("review"),
    [NOTES]: "Notes.",
    "mcp/github.json": JSON.stringify({
      name: "github",
      transport: "http",
      url: "https://api.example.com/mcp",
    }),
  }
  await release({ slug, version: "1.0.0", tier, files })
  return { slug, files }
}

const add = (
  accountId: string,
  bagId: string,
  slug: string,
  pin: string | null = null
) =>
  versions.addPack({ accountId, machineId: null }, bagId, {
    changeId: randomUUID(),
    slug,
    pin,
  })

const entry = async (accountId: string, slug: string) =>
  (await packView.screen(accountId))?.packs.find((pack) => pack.slug === slug)

test("a pack says what it holds, and what the bag did to it", async () => {
  const { account, tool } = await newTool()
  const { slug } = await newPack()
  const holds = [
    { kind: "skills", count: 1 },
    { kind: "mcp", count: 1 },
  ]
  expect(await entry(account.id, slug)).toMatchObject({
    name: "Test pack",
    tier: "free",
    latestVersion: "1.0.0",
    canAdd: true,
    holds,
    inBag: null,
  })

  await add(account.id, tool.bagId, slug)
  await tool.push({ [REVIEW]: skill("review", "Mine."), [NOTES]: null }, 1)
  expect(await entry(account.id, slug)).toMatchObject({
    holds,
    inBag: {
      pin: null,
      version: "1.0.0",
      held: false,
      overrides: [
        { path: REVIEW, state: "changed" },
        { path: NOTES, state: "removed" },
      ],
      skipped: [],
    },
  })
})

test("files of a pack that clash with the bag's own are named", async () => {
  const { account, tool } = await newTool()
  await tool.push({ "skills/review/NOTES.md": "Mine." }, 0)
  const { slug } = await newPack()
  await add(account.id, tool.bagId, slug)
  expect((await entry(account.id, slug))?.inBag).toMatchObject({
    overrides: [],
    skipped: [NOTES],
  })
})

test("a pinned pack keeps its release, and all releases are listed", async () => {
  const { account, tool } = await newTool()
  const { slug, files } = await newPack()
  const more = { ...files, "skills/more/SKILL.md": skill("more") }
  await add(account.id, tool.bagId, slug, "1.0.0")
  await release({ slug, version: "1.1.0", files: more })

  expect(await entry(account.id, slug)).toMatchObject({
    latestVersion: "1.1.0",
    inBag: { pin: "1.0.0", version: "1.0.0" },
  })
  expect(await releaseHistory(slug)).toMatchObject([
    { version: "1.1.0", changelog: "What is new in 1.1.0" },
    { version: "1.0.0", changelog: "What is new in 1.0.0" },
  ])
  const skills = async () => {
    const about = { bagId: tool.bagId, slug }
    const detail = await packView.detail(account.id, about)
    return detail?.groups[0]?.items.map(({ title }) => title)
  }
  expect(await skills()).toEqual(["review"])
  await add(account.id, tool.bagId, slug)
  expect(await skills()).toEqual(["more", "review"])
})

test("on Free a paid pack is shown without the commands in it", async () => {
  const { account, tool } = await newTool()
  const { slug } = await newPack("paid")
  expect(await entry(account.id, slug)).toMatchObject({
    tier: "paid",
    canAdd: false,
    inBag: null,
  })
  const detail = await packView.detail(account.id, { bagId: tool.bagId, slug })
  expect(detail?.groups).toMatchObject([
    {
      kind: "skills",
      items: [
        { title: "review", description: "Use when a test needs review." },
      ],
    },
    { kind: "mcp", items: [{ title: "github" }] },
  ])
  expect(JSON.stringify(detail)).not.toContain("api.example.com")
})

test("after Pro a paid pack is held at the release it had", async () => {
  const { account, tool } = await newTool()
  await goPro(account.id)
  const { slug } = await newPack("paid")
  await add(account.id, tool.bagId, slug)
  expect((await entry(account.id, slug))?.inBag?.held).toBe(false)
  await endPro(account.id)
  expect(await entry(account.id, slug)).toMatchObject({
    canAdd: false,
    inBag: { held: true, version: "1.0.0" },
  })
})

test("a pack is never shown for the bag of another account", async () => {
  const { tool } = await newTool()
  const { slug } = await newPack()
  const bob = await newAccount()
  await expect(
    packView.detail(bob.id, { bagId: tool.bagId, slug })
  ).rejects.toMatchObject({ code: "not_found" })
  expect((await packView.screen(bob.id))?.bag.id).not.toBe(tool.bagId)
})
