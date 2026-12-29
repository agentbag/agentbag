import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@workspace/ui/components/input-group"
import { SearchIcon } from "lucide-react"
import { useEffect, useRef } from "react"
import { ButtonLink } from "@/components/button-link"
import type { Group } from "@/server/services/bagContents"
import { GROUPS } from "./groups"
import { plural } from "./text"

/**
 * The parts of a bag, to go from one to the other, and a field that narrows what
 * is shown. It stays at the top while a long list scrolls under it.
 */
export function SectionBar({
  groups,
  section,
  text,
  onText,
}: {
  groups: Group[]
  /** Without one, all of them are shown. */
  section: Group["kind"] | undefined
  text: string
  onText: (text: string) => void
}) {
  const bar = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLElement>(null)
  // On a phone the bar is wider than the screen, so it brings the chosen part in.
  useEffect(() => {
    const nav = list.current
    const chosen = nav?.querySelector<HTMLElement>(
      section ? `[data-section="${section}"]` : "[data-section=all]"
    )
    if (!nav || !chosen) return
    nav.scrollLeft =
      chosen.offsetLeft - (nav.clientWidth - chosen.offsetWidth) / 2
  }, [section])

  const parts = [
    {
      key: "all" as const,
      title: "All",
      total: groups.reduce((sum, { total }) => sum + total, 0),
    },
    ...groups.map(({ kind, total }) => ({
      key: kind,
      title: GROUPS[kind].title,
      total,
    })),
    // Its last item went: the address still names it.
    ...(section && !groups.some(({ kind }) => kind === section)
      ? [{ key: section, title: GROUPS[section].title, total: 0 }]
      : []),
  ]
  const name = section ? GROUPS[section].title : "the bag"
  return (
    // The mark stays where the bar began, however far the page is scrolled.
    <>
      <div ref={bar} className="-mb-6" />
      <div className="sticky top-0 z-10 -mx-4 flex flex-col gap-2 border-b bg-background px-4 py-2 md:mx-0 md:px-0">
        <nav
          ref={list}
          aria-label="Parts of the bag"
          className="no-scrollbar relative -m-1 flex gap-1 overflow-x-auto p-1"
        >
          {parts.map(({ key, title, total }) => {
            const isChosen = key === (section ?? "all")
            return (
              <ButtonLink
                key={key}
                data-section={key}
                from="/bag"
                to="."
                search={(prev) => ({
                  ...prev,
                  section: key === "all" ? undefined : key,
                })}
                resetScroll={false}
                preload={false}
                // The router would mark "All" as well, because it asks for less.
                activeOptions={{ explicitUndefined: true }}
                aria-current={isChosen ? "page" : undefined}
                aria-label={`${title}, ${plural(total, "item")}`}
                variant={isChosen ? "secondary" : "ghost"}
                onClick={() => {
                  // The other part starts at its first item.
                  const top = bar.current?.getBoundingClientRect().top ?? 0
                  if (top < 0) bar.current?.scrollIntoView()
                }}
              >
                {title}
                <span className="text-muted-foreground text-xs tabular-nums">
                  {total.toLocaleString("en")}
                </span>
              </ButtonLink>
            )
          })}
        </nav>
        <InputGroup>
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            aria-label={`Filter ${name} by name`}
            placeholder={`Filter ${name} by name`}
            autoComplete="off"
            value={text}
            onChange={(event) => onText(event.target.value)}
          />
        </InputGroup>
      </div>
    </>
  )
}
