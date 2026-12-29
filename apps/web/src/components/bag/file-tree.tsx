import {
  hotkeysCoreFeature,
  selectionFeature,
  syncDataLoaderFeature,
} from "@headless-tree/core"
import { useTree } from "@headless-tree/react"
import { Tree, TreeItem, TreeItemLabel } from "@/components/reui/tree"
import { onIntent } from "@/lib/on-intent"
import type { ItemFile } from "@/server/services/bagContents"

type Node = { name: string; children: string[] }
const ROOT = ""

/** Folders and files by path. A folder's path ends in a slash. */
function nodesOf(files: ItemFile[]) {
  const nodes = new Map<string, Node>([[ROOT, { name: ROOT, children: [] }]])
  for (const { name } of files) {
    let parent = ROOT
    for (const part of name.match(/[^/]+\/?/g) ?? []) {
      const path = parent + part
      if (!nodes.has(path)) {
        nodes.set(path, { name: part.replace("/", ""), children: [] })
        nodes.get(parent)?.children.push(path)
      }
      parent = path
    }
  }
  return nodes
}

/** Give it a new `key` when the files change: the tree reads them once. */
export function FileTree({
  files,
  selected,
  onSelect,
  onAim,
}: {
  files: ItemFile[]
  selected: string
  onSelect: (name: string) => void
  /** A person is about to press this file. */
  onAim: (name: string) => void
}) {
  const nodes = nodesOf(files)
  const tree = useTree<Node>({
    rootItemId: ROOT,
    initialState: {
      expandedItems: [...nodes.keys()].filter((path) => path.endsWith("/")),
    },
    state: { selectedItems: [selected] },
    // Only a press on a file selects: a folder opens and closes.
    setSelectedItems: () => {},
    onPrimaryAction: (item) => {
      if (!item.isFolder()) onSelect(item.getId())
    },
    getItemName: (item) => item.getItemData().name,
    isItemFolder: (item) => item.getId().endsWith("/"),
    dataLoader: {
      getItem: (path) => nodes.get(path) ?? { name: path, children: [] },
      getChildren: (path) => nodes.get(path)?.children ?? [],
    },
    features: [syncDataLoaderFeature, selectionFeature, hotkeysCoreFeature],
  })
  return (
    <Tree
      indent={16}
      tree={{ getContainerProps: () => tree.getContainerProps("Files") }}
    >
      {tree.getItems().map((item) => (
        <TreeItem
          key={item.getId()}
          item={item}
          className="text-start"
          {...onIntent(() => onAim(item.getId()))}
        >
          <TreeItemLabel className="min-w-0 break-all bg-transparent" />
        </TreeItem>
      ))}
    </Tree>
  )
}
