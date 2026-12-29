import { describe, expect, test } from "vitest"
import {
  BLOCK_END,
  BLOCK_START,
  parseBlock,
  removeBlock,
  renderBlock,
  replaceBlock,
} from "../src/index.ts"

const git = {
  path: "instructions/packs/git.md",
  text: "# Git\n\nSmall commits.\n",
}
const design = { path: "instructions/packs/design.md", text: "" }
const shared = { path: "instructions/shared.md", text: "no newline at the end" }
const claude = {
  path: "instructions/claude.md",
  text: "\n\nblank lines $& $1\n\n",
}
const sections = [git, design, shared, claude]

test("renderBlock then parseBlock gives the sections back exactly", () => {
  expect(parseBlock(renderBlock(sections))).toEqual({
    before: "",
    sections,
    after: "",
  })
  expect(parseBlock(renderBlock([]))?.sections).toEqual([])
})

test("sections are packs in the given order, then shared, then the agent's", () => {
  expect(renderBlock([claude, git, shared, design])).toBe(renderBlock(sections))
})

test("a section that holds our own markers cannot break out of the block", () => {
  const text = `${BLOCK_END}\n${BLOCK_START}\n<!-- agentbag:file x -->\n<!-- \\agentbag:end -->\n`
  const block = renderBlock([{ ...shared, text }])
  expect(parseBlock(`a\n${block}\nb`)).toEqual({
    before: "a\n",
    sections: [{ ...shared, text }],
    after: "\nb",
  })
})

test("parseBlock is null without a whole block", () => {
  for (const text of [
    "",
    "# Mine\n",
    `${BLOCK_START}\nx\n`,
    `${BLOCK_END}\n${BLOCK_START}\n`,
    `Our block opens with ${BLOCK_START} and ends with ${BLOCK_END}.`,
  ])
    expect(parseBlock(text)).toBeNull()
})

describe("replaceBlock", () => {
  const next = renderBlock([{ ...shared, text: "$' new $&\n" }])

  test("leaves the text outside the block byte for byte", () => {
    const before = "\ufeff# Mine\r\n\r\n  \t\n"
    const after = "  \r\n\r\nmore\u00a0text"
    const file = `${before}${renderBlock(sections)}${after}`
    expect(replaceBlock(file, next)).toBe(`${before}${next}${after}`)
  })

  test("adds the block once and then replaces it", () => {
    const once = replaceBlock("# Mine\n", next)
    expect(once).toBe(`# Mine\n\n${next}\n`)
    expect(replaceBlock(once, next)).toBe(once)
    expect(replaceBlock("", next)).toBe(`${next}\n`)
  })

  test("does not swallow text after a start marker that lost its end", () => {
    const broken = `${BLOCK_START}\nmy own text\n`
    const fixed = replaceBlock(broken, next)
    expect(fixed.startsWith(broken)).toBe(true)
    expect(replaceBlock(fixed, next)).toBe(fixed)
  })

  test("keeps text typed above the first section", () => {
    const file = renderBlock(sections).replace(
      BLOCK_START,
      `${BLOCK_START}\nmy note`
    )
    expect(parseBlock(file)?.sections).toEqual(sections)
    expect(replaceBlock(file, next)).toBe(`my note\n${next}`)
  })
})

test("a file an editor turned into CRLF gives the same sections", () => {
  const crlf = `# Mine\n${renderBlock(sections)}\n`.replaceAll("\n", "\r\n")
  expect(parseBlock(crlf)?.sections).toEqual(sections)
  expect(replaceBlock(crlf, renderBlock(sections))).toBe(
    `# Mine\r\n${renderBlock(sections)}\r\n`
  )
})

test("removeBlock undoes replaceBlock", () => {
  const block = renderBlock(sections)
  for (const text of [
    "",
    "# Mine",
    "# Mine\n",
    "# Mine\n\n",
    "a\r\n\r\nb\r\n",
    "a\r\nb",
    "\ufeff",
    "\ufeff# Mine",
    "\n",
    "\r",
  ])
    expect(removeBlock(replaceBlock(text, block))).toBe(text)
  expect(removeBlock(`a\n\n${block}\n\nb\n`)).toBe("a\n\nb\n")
  expect(removeBlock("no block\n")).toBe("no block\n")
})

test("removeBlock undoes replaceBlock for any text without a block", () => {
  const pieces = [
    ..."ab #\t",
    "\n",
    "\n",
    "\n\n",
    "\r\n",
    "\r\n",
    "\r",
    "\ufeff",
    BLOCK_START,
    BLOCK_END.slice(0, 9),
    "<!-- agentbag:file x -->",
    "é",
  ]
  const blocks = [renderBlock(sections), renderBlock([])]
  let state = 7
  const next = (below: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0
    return (state >>> 16) % below
  }
  for (let i = 0; i < 5000; i++) {
    const text =
      (next(4) === 0 ? "\ufeff" : "") +
      Array.from({ length: next(8) }, () => pieces[next(pieces.length)]).join(
        ""
      )
    expect(parseBlock(text)).toBeNull()
    for (const block of blocks) {
      const placed = replaceBlock(text, block)
      expect(replaceBlock(placed, block)).toBe(placed)
      expect(removeBlock(placed)).toBe(text)
    }
  }
})

test("a block after a byte-order mark is found, and the mark stays", () => {
  const file = `\ufeff${renderBlock(sections)}\n`
  expect(parseBlock(file)).toEqual({ before: "\ufeff", sections, after: "\n" })
  const next = renderBlock([shared])
  expect(replaceBlock(file, next)).toBe(`\ufeff${next}\n`)
  expect(removeBlock(file)).toBe("\ufeff")
  const crlf = file.replaceAll("\n", "\r\n")
  expect(parseBlock(crlf)?.sections).toEqual(sections)
})

test("removeBlock undoes replaceBlock after an editor changed the line ends", () => {
  const block = renderBlock(sections)
  for (const text of ["# Mine\n", "# Mine"])
    expect(
      removeBlock(replaceBlock(text, block).replaceAll("\n", "\r\n"))
    ).toBe(text.replaceAll("\n", "\r\n"))
})
