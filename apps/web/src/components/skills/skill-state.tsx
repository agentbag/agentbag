import { Badge } from "@/components/reui/badge"
import type { CatalogueState } from "@/server/services/skills"

/** What the bag has of a skill of the catalogue. */
export function SkillState({ state }: { state: CatalogueState }) {
  if (state === "new") return null
  if (state === "update") return <Badge variant="info-light">Update</Badge>
  if (state === "taken") return <Badge variant="outline">Name in use</Badge>
  return <Badge variant="success-light">In this bag</Badge>
}
