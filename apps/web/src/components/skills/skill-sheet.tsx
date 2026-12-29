import { useQuery } from "@tanstack/react-query"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet"
import {
  CircleAlertIcon,
  GitCommitHorizontalIcon,
  LockIcon,
  PencilIcon,
  ScaleIcon,
  SquareTerminalIcon,
} from "lucide-react"
import { type ReactNode, useRef } from "react"
import { Change } from "@/components/bag/file-change"
import {
  CodeSkeleton,
  Facts,
  LoadProblem,
  useLastShown,
} from "@/components/bag/parts"
import { plural } from "@/components/bag/text"
import { useBagChange } from "@/components/bag/use-bag-change"
import { ButtonLink } from "@/components/button-link"
import { ProgressButton } from "@/components/form"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { Badge } from "@/components/reui/badge"
import { Frame, FrameHeader, FramePanel } from "@/components/reui/frame"
import { BILLING_PATH } from "@/lib/billing-path"
import {
  catalogueFileQuery,
  catalogueSkillQuery,
  packSkillFileQuery,
  packSkillQuery,
  skillUpdateQuery,
} from "@/lib/skill-queries"
import type { BagChange } from "@/server/functions/bag"
import type { ItemFile } from "@/server/services/bagContents"
import type {
  AddressSkill,
  CatalogueEntry,
  PackSkills,
  SkillScreen,
} from "@/server/services/skills"
import { FileContents, SkillFiles } from "./skill-files"
import { licenceText, SourceLink } from "./skill-source"
import { SkillState } from "./skill-state"

export type OpenPackSkill = {
  pack: PackSkills
  skill: PackSkills["skills"][number]
}
/** What the sheet shows: a skill of one of the three ways in. */
export type OpenSkill =
  | { from: "catalogue"; entry: CatalogueEntry }
  | ({ from: "pack" } & OpenPackSkill)
  | { from: "address"; skill: AddressSkill }

function keyOf(open: OpenSkill) {
  if (open.from === "catalogue") return open.entry.id
  if (open.from === "pack") return `${open.pack.slug}/${open.skill.name}`
  return open.skill.tag
}

export function SkillSheet({
  screen,
  open,
  onClose,
}: {
  screen: SkillScreen
  open: OpenSkill | undefined
  onClose: () => void
}) {
  const shown = useLastShown(open)
  const popup = useRef<HTMLDivElement>(null)
  return (
    <Sheet
      open={open !== undefined}
      onOpenChange={(isOpen) => isOpen || onClose()}
    >
      <SheetContent
        ref={popup}
        // What it says comes before its first button. Not the sheet itself: the
        // file tree in it draws a ring on every row when its parent has focus.
        initialFocus={() =>
          popup.current?.querySelector<HTMLElement>("[data-slot=sheet-title]")
        }
        className="data-[side=right]:w-full data-[side=right]:sm:max-w-3xl"
      >
        {shown?.from === "catalogue" && (
          <CatalogueView
            key={keyOf(shown)}
            entry={shown.entry}
            screen={screen}
          />
        )}
        {shown?.from === "pack" && (
          <PackSkillView key={keyOf(shown)} {...shown} screen={screen} />
        )}
        {shown?.from === "address" && (
          <AddressView
            key={keyOf(shown)}
            skill={shown.skill}
            screen={screen}
            onAdded={onClose}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}

function Head({
  title,
  badge,
  description,
  facts,
  children,
}: {
  title: string
  badge?: ReactNode
  description: string | null
  facts: { key: string; node: ReactNode }[]
  children: ReactNode
}) {
  return (
    <SheetHeader className="pr-14">
      <div className="flex flex-wrap items-center gap-2">
        <SheetTitle tabIndex={-1} className="min-w-0 break-words outline-none">
          {title}
        </SheetTitle>
        {badge}
      </div>
      {description && (
        <SheetDescription className="line-clamp-4 break-words">
          {description}
        </SheetDescription>
      )}
      <div className="pt-1 text-muted-foreground text-xs">
        <Facts facts={facts} />
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-3">
        {children}
      </div>
    </SheetHeader>
  )
}

function Body({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pt-1 pb-4">
      {children}
    </div>
  )
}

function Scripts({ files }: { files: string[] }) {
  if (files.length === 0) return null
  return (
    <Alert variant="warning" role="note">
      <SquareTerminalIcon />
      <AlertTitle className="line-clamp-none">
        {plural(files.length, "script file")}: an agent may run{" "}
        {files.length === 1 ? "it" : "them"}
      </AlertTitle>
      <AlertDescription>
        <ul className="flex flex-wrap gap-x-4">
          {files.map((file) => (
            <li key={file} className="break-all font-mono">
              {file}
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  )
}

/** A button that changes the bag, for a skill of the sheet. */
function ChangeSkill({
  screen: { bag, seq },
  change: wanted,
  inverse,
  outline = false,
  disabled = false,
  onDone,
  children,
}: {
  screen: SkillScreen
  change: BagChange
  /** What takes it back in a bag that never held anything. */
  inverse?: BagChange
  outline?: boolean
  disabled?: boolean
  onDone?: () => void
  children: ReactNode
}) {
  const { change, busy, blocked } = useBagChange(bag.id, seq)
  return (
    <ProgressButton
      type="button"
      variant={outline ? "outline" : "default"}
      busy={busy}
      disabled={disabled || blocked || bag.readOnly}
      title={bag.readOnly ? "Read-only on your plan" : undefined}
      onClick={() => change(wanted, { inverse, onDone })}
    >
      {children}
    </ProgressButton>
  )
}

// From the catalogue

function CatalogueView({
  entry,
  screen,
}: {
  entry: CatalogueEntry
  screen: SkillScreen
}) {
  const { id, name, description, author, licence, commit, state } = entry
  const { data, error, refetch } = useQuery(catalogueSkillQuery(id, commit))
  return (
    <>
      <Head
        title={name}
        badge={<SkillState state={state} />}
        description={description}
        facts={[
          { key: "author", node: `By ${author}` },
          { key: "licence", node: licenceText(licence) },
          { key: "source", node: <SourceLink source={entry} /> },
        ]}
      >
        {state === "new" && (
          <ChangeSkill
            screen={screen}
            change={{ do: "add-skill", id, commit }}
            inverse={{ do: "remove-item", id: `skills/${name}` }}
            // Nothing is added that was not shown.
            disabled={!data}
          >
            Add to bag
          </ChangeSkill>
        )}
        {state === "taken" && (
          <p className="text-muted-foreground text-sm">
            The bag has another skill of this name, its own or a pack's.
          </p>
        )}
        {(state === "added" || state === "update") && (
          <ChangeSkill
            screen={screen}
            change={{ do: "remove-item", id: `skills/${name}` }}
            outline
          >
            Remove
          </ChangeSkill>
        )}
      </Head>
      <Body>
        {state === "update" && <Update name={name} screen={screen} />}
        {error && !data && (
          <LoadProblem error={error} what="This skill" onRetry={refetch} />
        )}
        {data === null && (
          <Alert role="note">
            <CircleAlertIcon />
            <AlertDescription>
              This skill is not in the catalogue any more.
            </AlertDescription>
          </Alert>
        )}
        {data === undefined && !error && <CodeSkeleton />}
        {data && (
          <>
            <Scripts files={data.scripts} />
            <SkillFiles files={data.files}>
              {(file) => <CatalogueFile key={file.name} id={id} file={file} />}
            </SkillFiles>
          </>
        )}
      </Body>
    </>
  )
}

function CatalogueFile({ id, file }: { id: string; file: ItemFile }) {
  const { name, sha256 } = file
  const { data, error, refetch } = useQuery(
    catalogueFileQuery(id, name, sha256)
  )
  return (
    <FileContents name={name} view={data} error={error} onRetry={refetch} />
  )
}

const FILE_STATUS = { added: "New", changed: "Changed", removed: "Removed" }

/** What a newer pinned commit changes, and the button that takes it. */
function Update({ name, screen }: { name: string; screen: SkillScreen }) {
  const { data, error, refetch } = useQuery(
    skillUpdateQuery(screen.bag.id, name)
  )
  if (error && !data) {
    return <LoadProblem error={error} what="The update" onRetry={refetch} />
  }
  if (data === undefined) return <CodeSkeleton />
  if (data === null) return null
  const { commit, fromCommit, changedByYou, files } = data
  return (
    <section className="flex flex-col gap-3" aria-label="Update">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="text-sm">
          The catalogue moved from {fromCommit.slice(0, 7)} to{" "}
          {commit.slice(0, 7)}.{" "}
          {files.length > 0
            ? "This is what changes in your copy."
            : "Your copy has the new files already."}
        </p>
        <ChangeSkill
          screen={screen}
          change={{ do: "update-skill", name, commit }}
        >
          Update my copy
        </ChangeSkill>
      </div>
      {changedByYou && files.length > 0 && (
        <Alert variant="warning" role="note">
          <PencilIcon />
          <AlertTitle>You changed this skill</AlertTitle>
          <AlertDescription>
            The update puts its files in the place of yours. Yours stay in the
            history.
          </AlertDescription>
        </Alert>
      )}
      {files.map(({ path, status, change }) => (
        <Frame key={path} stacked spacing="sm">
          <FrameHeader className="flex-row flex-wrap items-center gap-2">
            <h3 className="min-w-0 break-all font-mono text-sm">{path}</h3>
            <Badge variant="outline">{FILE_STATUS[status]}</Badge>
          </FrameHeader>
          <FramePanel className="p-0">
            <Change change={change} path={path} />
          </FramePanel>
        </Frame>
      ))}
      <h3 className="pt-2 font-medium text-sm">All files of the new version</h3>
    </section>
  )
}

// From one of our packs

function PackSkillView({
  pack,
  skill,
  screen,
}: OpenPackSkill & { screen: SkillScreen }) {
  const { slug, name, tier, inBag, canRead } = pack
  const choice = { bagId: screen.bag.id, slug, name: skill.name }
  const { data, error, refetch } = useQuery({
    ...packSkillQuery(choice),
    enabled: canRead,
  })
  const isLocked = !canRead || data?.status === "locked"
  return (
    <>
      <Head
        title={skill.name}
        badge={inBag && <Badge variant="success-light">In this bag</Badge>}
        description={skill.description}
        facts={[
          { key: "pack", node: `Part of the pack ${name}` },
          { key: "tier", node: tier === "paid" ? "Premium" : "Free" },
        ]}
      >
        {isLocked && <ButtonLink to={BILLING_PATH}>Get Pro</ButtonLink>}
        <ButtonLink
          to="/bag/packs"
          search={{ bag: screen.bag.slug, pack: slug }}
          variant="outline"
        >
          Open the pack
        </ButtonLink>
      </Head>
      <Body>
        {isLocked && (
          <Alert role="note">
            <LockIcon />
            <AlertTitle>This skill comes with Pro</AlertTitle>
            <AlertDescription>
              {pack.summary} You can read its files once you are on Pro.
            </AlertDescription>
          </Alert>
        )}
        {error && !data && (
          <LoadProblem error={error} what="This skill" onRetry={refetch} />
        )}
        {data?.status === "gone" && (
          <Alert role="note">
            <CircleAlertIcon />
            <AlertDescription>
              This skill is not in the pack any more.
            </AlertDescription>
          </Alert>
        )}
        {data === undefined && !error && !isLocked && <CodeSkeleton />}
        {data?.status === "open" && (
          <SkillFiles files={data.files}>
            {(file) => <PackFile key={file.name} skill={choice} file={file} />}
          </SkillFiles>
        )}
      </Body>
    </>
  )
}

function PackFile({
  skill,
  file: { name, sha256 },
}: {
  skill: { bagId: string; slug: string; name: string }
  file: ItemFile
}) {
  const { data, error, refetch } = useQuery(
    packSkillFileQuery(skill, name, sha256)
  )
  return (
    <FileContents name={name} view={data} error={error} onRetry={refetch} />
  )
}

// From an address

function AddressView({
  skill,
  screen,
  onAdded,
}: {
  skill: AddressSkill
  screen: SkillScreen
  onAdded: () => void
}) {
  const { repository, path, commit, tag, name, licence } = skill
  return (
    <>
      <Head
        title={name}
        description={skill.description}
        facts={[
          { key: "licence", node: licenceText(licence) },
          { key: "source", node: <SourceLink source={skill} /> },
        ]}
      >
        <ChangeSkill
          screen={screen}
          change={{
            do: "add-skill-from-address",
            repository,
            path,
            commit,
            tag,
          }}
          inverse={{ do: "remove-item", id: `skills/${name}` }}
          onDone={onAdded}
        >
          Add to bag
        </ChangeSkill>
      </Head>
      <Body>
        {!licence && (
          <Alert variant="warning" role="note">
            <ScaleIcon />
            <AlertTitle>No licence found</AlertTitle>
            <AlertDescription>
              You are responsible for the right to use this skill.
            </AlertDescription>
          </Alert>
        )}
        {skill.byCommit && (
          <Alert variant="warning" role="note">
            <GitCommitHorizontalIcon />
            <AlertTitle className="line-clamp-none">
              This address names one commit
            </AlertTitle>
            <AlertDescription>
              GitHub also shows commits of other people's copies of a repository
              under its name. Be sure of who gave you the address.
            </AlertDescription>
          </Alert>
        )}
        <Scripts files={skill.scripts} />
        <SkillFiles files={skill.files}>
          {({ name, view }) => (
            <FileContents key={name} name={name} view={view} />
          )}
        </SkillFiles>
      </Body>
    </>
  )
}
