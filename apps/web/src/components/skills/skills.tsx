import { Link } from "@tanstack/react-router"
import { Button } from "@workspace/ui/components/button"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@workspace/ui/components/input-group"
import { Skeleton } from "@workspace/ui/components/skeleton"
import { BookOpenIcon, ChevronRightIcon, SearchIcon } from "lucide-react"
import { type ReactNode, useState } from "react"
import { ItemRowSkeleton } from "@/components/bag/contents"
import { Facts } from "@/components/bag/parts"
import { plural } from "@/components/bag/text"
import { ButtonLink } from "@/components/button-link"
import { ChoiceMenu } from "@/components/choice-menu"
import { Badge } from "@/components/reui/badge"
import { FramePanel } from "@/components/reui/frame"
import { Section } from "@/components/security/section"
import { SKILL_CATEGORIES } from "@/lib/skill-categories"
import type {
  CatalogueEntry,
  PackSkills as Pack,
  SkillScreen,
} from "@/server/services/skills"
import { findSkills, NO_FILTER, optionsOf } from "./search"
import { SkillState } from "./skill-state"

/**
 * arXiv 2605.24050 measured agents with libraries of 52, 102 and 202 skills:
 * already with the smallest they passed fewer tasks.
 */
const MANY_SKILLS = 50

export function SkillCount({ count }: { count: number }) {
  return (
    <p className="text-muted-foreground text-sm">
      This bag holds {plural(count, "skill")}.
      {count > MANY_SKILLS &&
        ` In a published test, agents already chose worse with about ${MANY_SKILLS}. Keep those you use.`}
    </p>
  )
}

const OPEN_TITLE = "Open sources"
const OPEN_ABOUT =
  "Other people's work. We pinned and scanned these skills, but did not test them."

export function OpenSkills({
  skills,
  canReadGitHub,
}: Pick<SkillScreen, "skills" | "canReadGitHub">) {
  const [filter, setFilter] = useState(NO_FILTER)
  const { sources, categories } = optionsOf(skills)
  const found = findSkills(skills, filter)
  return (
    <Section
      title={<Counted title={OPEN_TITLE} count={found.length} />}
      description={OPEN_ABOUT}
    >
      {skills.length > 0 && (
        <FramePanel className="flex flex-wrap items-center gap-2">
          <InputGroup className="min-w-48 flex-1 max-sm:basis-full">
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              aria-label="Search skills"
              placeholder="Search by name or purpose"
              value={filter.text}
              onChange={(event) =>
                setFilter({ ...filter, text: event.target.value })
              }
            />
          </InputGroup>
          <ChoiceMenu
            name="Category"
            all="All categories"
            options={categories}
            value={filter.category}
            onChange={(category) => setFilter({ ...filter, category })}
          />
          <ChoiceMenu
            name="Source"
            all="All sources"
            options={sources}
            value={filter.source}
            onChange={(source) => setFilter({ ...filter, source })}
          />
        </FramePanel>
      )}
      {found.length === 0 && (
        <FramePanel className="flex flex-wrap items-center justify-between gap-3 text-muted-foreground text-sm">
          {skills.length === 0
            ? `The catalogue is empty for now.${canReadGitHub ? " You can add a skill from its GitHub address." : ""}`
            : "No skill matches."}
          {skills.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setFilter(NO_FILTER)}
            >
              Show all
            </Button>
          )}
        </FramePanel>
      )}
      {found.map((skill) => (
        <CatalogueRow key={skill.id} skill={skill} />
      ))}
    </Section>
  )
}

function CatalogueRow({ skill }: { skill: CatalogueEntry }) {
  const {
    id,
    name,
    description,
    repository,
    licence,
    scripts,
    state,
    category,
  } = skill
  return (
    <SkillRow
      name={name}
      search={{ skill: id }}
      badges={
        <>
          <Badge variant="outline">{licence}</Badge>
          <SkillState state={state} />
        </>
      }
      description={description}
      facts={
        <Facts
          facts={[
            { key: "category", node: SKILL_CATEGORIES[category] },
            { key: "source", node: repository },
            ...(scripts > 0
              ? [{ key: "scripts", node: plural(scripts, "script file") }]
              : []),
          ]}
        />
      }
    />
  )
}

export function PackSkills({
  packs,
  bag,
}: {
  packs: Pack[]
  bag: SkillScreen["bag"]
}) {
  const shown = packs.filter(({ skills }) => skills.length > 0)
  if (shown.length === 0) {
    return (
      <Section
        title={<h2>Our packs</h2>}
        description="Small setups made by us."
      >
        <FramePanel className="text-muted-foreground text-sm">
          No pack with skills is published yet.
        </FramePanel>
      </Section>
    )
  }
  return shown.map(({ slug, name, tier, inBag, canRead, skills }) => (
    <Section
      key={slug}
      title={
        <>
          <h2>{name}</h2>
          {tier === "paid" ? (
            <Badge variant="invert-light">Premium</Badge>
          ) : (
            <Badge variant="outline">Free</Badge>
          )}
          {inBag && <Badge variant="success-light">In this bag</Badge>}
        </>
      }
      description={
        canRead
          ? "Read each skill here. The pack is added as a whole."
          : "Comes with Pro. You see what each skill is for."
      }
      action={
        <ButtonLink
          to="/bag/packs"
          search={{ bag: bag.slug, pack: slug }}
          variant="outline"
          size="sm"
          aria-label={`Open the pack ${name}`}
        >
          Open pack
        </ButtonLink>
      }
    >
      {skills.map((skill) => (
        <SkillRow
          key={skill.name}
          name={skill.name}
          search={{ pack: slug, name: skill.name }}
          description={skill.description}
        />
      ))}
    </Section>
  ))
}

function Counted({ title, count }: { title: string; count: number }) {
  return (
    <>
      <h2>{title}</h2>
      <Badge variant="outline" className="tabular-nums">
        {count}
      </Badge>
    </>
  )
}

function SkillRow({
  name,
  search,
  badges,
  description,
  facts,
}: {
  name: string
  search: { skill: string } | { pack: string; name: string }
  badges?: ReactNode
  description: string | null
  facts?: ReactNode
}) {
  return (
    <FramePanel className="flex min-h-15 items-center gap-3 py-2 transition-colors has-[a:focus-visible]:bg-muted/50 has-[a:hover]:bg-muted/50">
      <span className="text-muted-foreground *:size-4">
        <BookOpenIcon />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Link
            from="/bag/skills"
            to="."
            search={(prev) => ({ ...prev, ...search })}
            resetScroll={false}
            preload={false}
            // The link covers its row, so all of it can be pressed.
            className="min-w-0 break-words font-medium text-sm outline-none after:absolute after:inset-0 focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"
          >
            {name}
          </Link>
          {badges}
        </div>
        {description && (
          <p className="line-clamp-2 break-words text-muted-foreground text-sm">
            {description}
          </p>
        )}
        {facts && <div className="text-muted-foreground text-xs">{facts}</div>}
      </div>
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
    </FramePanel>
  )
}

export function SkillsSkeleton() {
  return (
    <div className="flex flex-col gap-6" role="status" aria-label="Loading">
      <Skeleton className="my-0.5 h-4 w-44" />
      {/* The three tabs. */}
      <Skeleton className="h-8 w-80 max-w-full max-md:h-12.5" />
      <Section title={<h2>{OPEN_TITLE}</h2>} description={OPEN_ABOUT}>
        <FramePanel>
          <Skeleton className="h-8 w-full max-md:h-11" />
        </FramePanel>
        <ItemRowSkeleton />
        <ItemRowSkeleton />
        <ItemRowSkeleton />
      </Section>
    </div>
  )
}
