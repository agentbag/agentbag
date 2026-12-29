import { parseUnifiedDiff } from "@/components/reui/code-block/code-block"

/**
 * The lines of one file's patch, `null` when nothing differs. The text comes
 * from a machine and may be made to look like a patch of its own, so that lines
 * go missing here. `raw` is then the patch itself, to be shown instead.
 */
export function readPatch(patch: string) {
  const files = parseUnifiedDiff(patch)
  const [file] = files
  if (!file) return patch === "" ? null : { ...NO_LINES, raw: patch }
  const [, , ...rows] = patch.split(/\r\n?|\n/)
  // A last line break, and the remark that a file ends without one.
  const wanted = rows.filter((row) => row !== "" && !row.startsWith("\\"))
  const isWhole = files.length === 1 && file.lines.length === wanted.length
  const { lines, added, removed } = file
  return { lines, added, removed, raw: isWhole ? null : patch }
}

const NO_LINES = { lines: [], added: 0, removed: 0 }
