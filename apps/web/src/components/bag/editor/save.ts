import { ItemName, scanForSecrets } from "@agentbag/contract"
import type { BagScreen } from "@/server/services/bagView"
import { useBagChange } from "../use-bag-change"

/** What every form of the editor gets. */
export type EditorProps = {
  screen: BagScreen
  /** Closes the editor without a question. */
  onDone: () => void
  /** Whether closing would lose something. */
  onDirty: (isDirty: boolean) => void
}

/** A file that is being edited: its text and the content that it replaces. */
export type Opened = { path: string; text: string; base: string }

/** Writes one file into the bag. Answers what went wrong, or `null`. */
export function useSave({ screen, onDone }: EditorProps) {
  const { attempt } = useBagChange(screen.bag.id, screen.head?.seq ?? 0)
  return async (path: string, text: string, base: string | null) => {
    const problem = await attempt({ do: "write", path, text, base })
    if (problem === null) onDone()
    return problem
  }
}

const NAME_RULE =
  "Use small letters, digits and single hyphens, such as code-review."

/** What is wrong with the name of a new item, or `null`. */
export const nameProblem = (name: string) =>
  ItemName.safeParse(name).success ? null : NAME_RULE

/**
 * Says where a text looks like it holds a secret, or `null`. The server looks
 * too; here it is found before the text leaves the browser.
 */
export function secretProblem(text: string) {
  const [first] = scanForSecrets(new TextEncoder().encode(text))
  if (!first) return null
  return `Line ${first.line} looks like it holds a secret. Take it out: a bag is copied to every machine, and secrets stay on yours.`
}

/** `null` for what is not JSON. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
