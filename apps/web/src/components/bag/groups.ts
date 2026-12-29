import {
  BookOpenIcon,
  BrainIcon,
  FileIcon,
  FileTextIcon,
  type LucideIcon,
  PlugIcon,
  PuzzleIcon,
  ZapIcon,
} from "lucide-react"
import type { Group, Item } from "@/server/services/bagContents"

/** The parts of a bag, as every screen names them. */
export const GROUPS: Record<
  Group["kind"],
  { title: string; description: string; icon: LucideIcon }
> = {
  skills: {
    title: "Skills",
    description: "What your agents know how to do.",
    icon: BookOpenIcon,
  },
  instructions: {
    title: "Instructions",
    description: "What your agents read before they start.",
    icon: FileTextIcon,
  },
  mcp: {
    title: "MCP servers",
    description: "Tools your agents can use.",
    icon: PlugIcon,
  },
  hooks: {
    title: "Hooks",
    description: "Commands that run by themselves.",
    icon: ZapIcon,
  },
  memory: {
    title: "Memory",
    description: "What your agents noted, project by project.",
    icon: BrainIcon,
  },
  plugins: {
    title: "Plugins",
    description: "Other people's programs that your agents download.",
    icon: PuzzleIcon,
  },
  other: {
    title: "Other files",
    description: "Files of a kind this page does not know.",
    icon: FileIcon,
  },
}

/** How many items of each part stand under each other when all parts are shown. */
const FIRST_ITEMS = 10

export type ShownGroup = Group & {
  /** Those of its items that are on the page. */
  shown: Item[]
}

/** The memory of a project is one item, so its notes count by their names too. */
function nameOf(kind: Group["kind"], { title, files }: Item) {
  if (kind !== "memory") return title
  return [title, ...files.map(({ path }) => path.split("/").at(-1))].join(" ")
}

/**
 * What the page shows: one part whole, or the start of each. With a text only
 * the items that have all of its words in their name, also those further down.
 */
export function shownGroups(
  groups: Group[],
  { section, text }: { section: Group["kind"] | undefined; text: string }
): ShownGroup[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  return groups.flatMap((group) => {
    if (section && group.kind !== section) return []
    if (words.length === 0) {
      const most = section ? group.items.length : FIRST_ITEMS
      return [{ ...group, shown: group.items.slice(0, most) }]
    }
    const shown = group.items.filter((item) => {
      const name = nameOf(group.kind, item).toLowerCase()
      return words.every((word) => name.includes(word))
    })
    return shown.length > 0 ? [{ ...group, shown }] : []
  })
}
