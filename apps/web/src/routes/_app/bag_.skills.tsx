import { useQuery } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@workspace/ui/components/tabs"
import { useState } from "react"
import { BagPicker } from "@/components/bag/bag-picker"
import { LoadProblem } from "@/components/bag/parts"
import { useLiveBags } from "@/components/bag/use-live-bags"
import { ReadOnlyBag } from "@/components/packs/read-only-bag"
import { PageHeader } from "@/components/shell/app-shell"
import { AddressForm } from "@/components/skills/address-form"
import { type OpenSkill, SkillSheet } from "@/components/skills/skill-sheet"
import {
  OpenSkills,
  PackSkills,
  SkillCount,
  SkillsSkeleton,
} from "@/components/skills/skills"
import { pageHead } from "@/lib/page-title"
import { readAhead } from "@/lib/queries"
import { skillScreenQuery } from "@/lib/skill-queries"
import type { AddressSkill, SkillScreen } from "@/server/services/skills"

const FROM = ["packs", "github"] as const

/** The page's address says what is open, so the back button closes it. */
type Search = {
  bag?: string
  /** Without it, the catalogue of open sources. */
  from?: (typeof FROM)[number]
  /** A skill of the catalogue, by its id. */
  skill?: string
  /** A skill of a pack: the pack's slug and the skill's name. */
  pack?: string
  name?: string
}

export const Route = createFileRoute("/_app/bag_/skills")({
  validateSearch: ({ bag, from, skill, pack, name }): Search => ({
    ...(typeof bag === "string" && { bag }),
    ...(FROM.some((each) => each === from) && { from: from as Search["from"] }),
    ...(typeof skill === "string" && { skill }),
    ...(typeof pack === "string" && { pack }),
    ...(typeof name === "string" && { name }),
  }),
  loaderDeps: ({ search: { bag } }) => ({ bag }),
  loader: ({ context, deps }) =>
    readAhead(context.queryClient, skillScreenQuery(deps.bag)),
  head: pageHead("Skills"),
  component: SkillsPage,
})

function SkillsPage() {
  const { bag: slug } = Route.useSearch()
  const navigate = Route.useNavigate()
  useLiveBags()
  const { data: screen, error, refetch } = useQuery(skillScreenQuery(slug))
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <PageHeader
          title="Skills"
          description="Read a skill, then add your own copy to the bag."
        />
        {screen && screen.bags.length > 1 && (
          <BagPicker
            bag={screen.bag}
            bags={screen.bags}
            onChoose={(bag) => navigate({ search: { bag } })}
          />
        )}
      </div>
      {error && !screen && (
        <LoadProblem error={error} what="The skills" onRetry={refetch} />
      )}
      {!error && screen === undefined && <SkillsSkeleton />}
      {screen && <SkillTabs screen={screen} />}
    </>
  )
}

function SkillTabs({ screen }: { screen: SkillScreen }) {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  // What an address gave is in no address of ours.
  const [found, setFound] = useState<AddressSkill>()
  const { bag } = search
  // An old address may name a part that this server has switched off.
  const isThere = search.from !== "github" || screen.canReadGitHub
  const from = (isThere && search.from) || "open"
  const panel = "flex flex-col gap-6 data-ending-style:hidden"
  return (
    <>
      {screen.bag.readOnly && <ReadOnlyBag />}
      <SkillCount count={screen.skillCount} />
      <Tabs
        value={from}
        onValueChange={(value) =>
          navigate({
            search: { bag, from: FROM.find((each) => each === value) },
            resetScroll: false,
          })
        }
        className="gap-6"
      >
        <TabsList>
          <TabsTrigger value="open" className="px-3 max-sm:px-2">
            Open sources
          </TabsTrigger>
          <TabsTrigger value="packs" className="px-3 max-sm:px-2">
            Our packs
          </TabsTrigger>
          {screen.canReadGitHub && (
            <TabsTrigger value="github" className="px-3 max-sm:px-2">
              GitHub address
            </TabsTrigger>
          )}
        </TabsList>
        <TabsContent value="open" className={panel}>
          <OpenSkills
            skills={screen.skills}
            canReadGitHub={screen.canReadGitHub}
          />
        </TabsContent>
        <TabsContent value="packs" className={panel}>
          <PackSkills packs={screen.packs} bag={screen.bag} />
        </TabsContent>
        {screen.canReadGitHub && (
          <TabsContent value="github" className={panel}>
            <AddressForm onFound={setFound} />
          </TabsContent>
        )}
      </Tabs>
      <SkillSheet
        screen={screen}
        open={openOf(screen, search, found)}
        onClose={() => {
          setFound(undefined)
          if (!search.skill && !search.pack) return
          navigate({
            search: { bag, from: search.from },
            replace: true,
            resetScroll: false,
          })
        }}
      />
    </>
  )
}

function openOf(
  screen: SkillScreen,
  { skill: id, pack: slug, name }: Search,
  found: AddressSkill | undefined
): OpenSkill | undefined {
  if (found) return { from: "address", skill: found }
  const entry = screen.skills.find((each) => each.id === id)
  if (entry) return { from: "catalogue", entry }
  const pack = screen.packs.find((each) => each.slug === slug)
  const skill = pack?.skills.find((each) => each.name === name)
  return pack && skill && { from: "pack", pack, skill }
}
