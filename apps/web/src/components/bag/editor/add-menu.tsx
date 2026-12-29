import { getRouteApi, Link } from "@tanstack/react-router"
import { Button } from "@workspace/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu"
import { PlusIcon, ScrollTextIcon, SearchIcon } from "lucide-react"
import type { BagScreen } from "@/server/services/bagView"
import { GROUPS } from "../groups"
import type { Addable } from "./editor"
import { missingInstructions } from "./text-forms"

/** Where in the bag it will be. */
const PART_OF = {
  skill: "skills",
  file: "skills",
  mcp: "mcp",
  hook: "hooks",
  script: "hooks",
  plugin: "plugins",
  instructions: "instructions",
} as const

/** Every part of a bag that can be written on the website. */
export function AddMenu({ screen }: { screen: BagScreen }) {
  const { bag } = screen
  const { hasMcpCatalog } = getRouteApi("/_app").useLoaderData().session
  const entries: [Addable, string, typeof PlusIcon][] = [
    ["skill", "Skill", GROUPS.skills.icon],
    ["mcp", "MCP server", GROUPS.mcp.icon],
    ["hook", "Hook", GROUPS.hooks.icon],
    ["script", "Hook script", ScrollTextIcon],
    ["plugin", "Plugin", GROUPS.plugins.icon],
    ...(missingInstructions(screen).length > 0
      ? [
          ["instructions", "Instructions", GROUPS.instructions.icon] as [
            Addable,
            string,
            typeof PlusIcon,
          ],
        ]
      : []),
  ]
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            disabled={bag.readOnly}
            title={bag.readOnly ? "Read-only on your plan" : undefined}
          />
        }
      >
        <PlusIcon data-icon="inline-start" />
        Add
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        {entries.map(([add, label, Icon]) => (
          <DropdownMenuItem
            key={add}
            render={
              <Link
                from="/bag"
                to="."
                search={(prev) => ({
                  bag: prev.bag,
                  view: prev.view,
                  // Behind the form is the part that what is added goes to.
                  section: prev.section && PART_OF[add],
                  add,
                })}
                resetScroll={false}
                preload={false}
              />
            }
          >
            <Icon />
            {label}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          render={<Link to="/bag/skills" search={{ bag: bag.slug }} />}
        >
          <SearchIcon />
          Browse skills
        </DropdownMenuItem>
        {hasMcpCatalog && (
          <DropdownMenuItem
            render={<Link to="/bag/mcp" search={{ bag: bag.slug }} />}
          >
            <SearchIcon />
            Browse MCP servers
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
