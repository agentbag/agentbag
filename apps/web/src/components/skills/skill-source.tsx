import { ExternalLinkIcon } from "lucide-react"
import type { SkillOrigin, SkillOrigins } from "@/server/db/schema"

type Source = Pick<SkillOrigin, "repository" | "path" | "commit">

/** The folder of a skill on GitHub, at the commit that was copied. */
const sourceUrl = ({ repository, path, commit }: Source) =>
  `https://github.com/${repository}/tree/${commit}/${encodeURI(path)}`

export function SourceLink({ source }: { source: Source }) {
  return (
    <a
      href={sourceUrl(source)}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex min-w-0 items-center gap-1 underline underline-offset-4 outline-none hover:text-foreground focus-visible:rounded-sm focus-visible:ring-3 focus-visible:ring-ring/50 max-md:min-h-11"
    >
      <span className="min-w-0 break-all">
        {source.repository} at {source.commit.slice(0, 7)}
      </span>
      <ExternalLinkIcon className="size-3 shrink-0" aria-hidden="true" />
    </a>
  )
}

export const licenceText = (licence: string | null) =>
  licence ? `${licence} licence` : "No licence found"

/** `item` is the id of an item of the bag, such as "skills/tidy". */
export function skillOrigin(origins: SkillOrigins, item: string) {
  const [, name] = /^skills\/(.+)$/.exec(item) ?? []
  return name && Object.hasOwn(origins, name) ? origins[name] : undefined
}

/** One line on a skill of the bag that somebody else wrote. */
export function SkillSource({ origin }: { origin: SkillOrigin | undefined }) {
  if (!origin) return null
  return (
    <p className="flex flex-wrap items-center gap-x-1 text-muted-foreground text-xs">
      Copied from{" "}
      {/* The comma stays with the link when the licence goes to the next line. */}
      <span className="inline-flex min-w-0 items-center">
        <SourceLink source={origin} />,
      </span>{" "}
      {licenceText(origin.licence)}
    </p>
  )
}
