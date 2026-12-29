import { canonicalJson, ItemName } from "@agentbag/contract"
import { useQuery } from "@tanstack/react-query"
import { Checkbox } from "@workspace/ui/components/checkbox"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@workspace/ui/components/field"
import { Input } from "@workspace/ui/components/input"
import {
  RadioGroup,
  RadioGroupItem,
} from "@workspace/ui/components/radio-group"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet"
import { CircleSlashIcon, ExternalLinkIcon } from "lucide-react"
import { useId, useRef, useState } from "react"
import {
  CodeSkeleton,
  Facts,
  LoadProblem,
  useLastShown,
} from "@/components/bag/parts"
import { useBagChange } from "@/components/bag/use-bag-change"
import { ButtonAnchor, ButtonLink } from "@/components/button-link"
import { ProgressButton } from "@/components/form"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { Badge } from "@/components/reui/badge"
import { CodeBlock } from "@/components/reui/code-block/code-block"
import {
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import { formatDay } from "@/lib/format"
import {
  type Choice,
  type Need,
  RUN_KINDS,
  type RunOption,
  runOptions,
  serverFrom,
  suggestedName,
} from "@/lib/mcp-catalog"
import { mcpDetailQuery } from "@/lib/mcp-queries"
import type { CatalogDetail, McpScreen } from "@/server/services/mcpCatalogView"
import { ServerPicture } from "./server-picture"

/** One server of the catalogue. `name` is from the page's address. */
export function ServerSheet({
  screen,
  name,
  onClose,
}: {
  screen: McpScreen
  name: string | undefined
  onClose: () => void
}) {
  const shown = useLastShown(name)
  const popup = useRef<HTMLDivElement>(null)
  return (
    <Sheet open={name !== undefined} onOpenChange={(open) => open || onClose()}>
      <SheetContent
        ref={popup}
        initialFocus={popup}
        className="outline-none data-[side=right]:w-full data-[side=right]:sm:max-w-3xl"
      >
        {shown && <ServerView key={shown} name={shown} screen={screen} />}
      </SheetContent>
    </Sheet>
  )
}

function ServerView({ name, screen }: { name: string; screen: McpScreen }) {
  const { data, error, refetch } = useQuery(mcpDetailQuery(screen.bag.id, name))
  if (data) return <Detail server={data} screen={screen} />
  return (
    <>
      <SheetHeader className="pr-14">
        <SheetTitle className="break-all">{name}</SheetTitle>
        {data === null && (
          <SheetDescription>
            This server is not in the catalogue any more.
          </SheetDescription>
        )}
      </SheetHeader>
      <div className="px-4">
        {error && (
          <LoadProblem error={error} what="This server" onRetry={refetch} />
        )}
        {!error && data === undefined && <CodeSkeleton />}
      </div>
    </>
  )
}

function Detail({
  server,
  screen,
}: {
  server: CatalogDetail
  screen: McpScreen
}) {
  const { name, title, description, publisher, version, inBag } = server
  const links = [
    { label: "Repository", href: server.repositoryUrl },
    { label: "Website", href: server.websiteUrl },
  ]
  return (
    <>
      <SheetHeader className="pr-14">
        <div className="flex flex-wrap items-center gap-2">
          <ServerPicture server={server} />
          <SheetTitle className="min-w-0 break-words">{title}</SheetTitle>
          {inBag.length > 0 && (
            <Badge variant="success-light">In your bag</Badge>
          )}
        </div>
        <SheetDescription className="break-words">
          {description}
        </SheetDescription>
        <code className="break-all font-mono text-muted-foreground text-xs">
          {name}
        </code>
        <div className="pt-1 text-muted-foreground text-xs">
          <Facts
            facts={[
              {
                key: "publisher",
                node: <span className="break-all">By {publisher}</span>,
              },
              {
                key: "version",
                node: <span className="break-all">Version {version}</span>,
              },
              {
                key: "updated",
                node: `Updated ${formatDay(server.updatedAt)}`,
              },
            ]}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-3 empty:hidden">
          {links.map(
            ({ label, href }) =>
              href && (
                <ButtonAnchor
                  key={label}
                  variant="outline"
                  size="sm"
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                >
                  {label}
                  <ExternalLinkIcon data-icon="inline-end" />
                </ButtonAnchor>
              )
          )}
        </div>
      </SheetHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto [scrollbar-gutter:stable] px-4 pt-1 pb-6">
        {inBag.length > 0 && <InBag server={server} screen={screen} />}
        <AddServer server={server} screen={screen} />
      </div>
    </>
  )
}

/** What the bag has of this server. It changes only on a click. */
function InBag({
  server: { name: entry, version, inBag },
  screen: { bag, seq },
}: {
  server: CatalogDetail
  screen: McpScreen
}) {
  const { change, busy, blocked } = useBagChange(bag.id, seq)
  return (
    <Frame stacked spacing="sm">
      <FrameHeader>
        <FrameTitle>
          <h3>In your bag</h3>
        </FrameTitle>
      </FrameHeader>
      {inBag.map((own) => (
        <FramePanel
          key={own.path}
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2"
        >
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="break-words font-medium text-sm">{own.name}</span>
            {own.version && (
              <span className="break-all text-muted-foreground text-xs">
                Version {own.version}
                {own.newer && `. The catalogue has ${own.newer}.`}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ButtonLink
              variant="outline"
              size="sm"
              to="/bag"
              search={{ bag: bag.slug, item: own.path }}
            >
              Open
            </ButtonLink>
            {own.newer && (
              <ProgressButton
                type="button"
                variant="outline"
                size="sm"
                busy={busy}
                disabled={blocked || bag.readOnly}
                onClick={() =>
                  change({
                    do: "update-server",
                    entry,
                    version,
                    path: own.path,
                  })
                }
              >
                Update
              </ProgressButton>
            )}
          </div>
        </FramePanel>
      ))}
    </Frame>
  )
}

function AddServer({
  server,
  screen,
}: {
  server: CatalogDetail
  screen: McpScreen
}) {
  const { entry, publisherKey, version } = server
  const { bag, seq } = screen
  const options = runOptions(entry)
  const usable = options.filter(({ problem }) => problem === null)
  const [index, setIndex] = useState(usable[0]?.index)
  const [name, setName] = useState(() =>
    suggestedName(server.name, publisherKey)
  )
  const [include, setInclude] = useState<string[]>([])
  const [refusal, setRefusal] = useState<string | null>(null)
  const { attempt, busy, blocked } = useBagChange(bag.id, seq)

  const option = usable.find((each) => each.index === index)
  if (!option) {
    return (
      <Alert role="note">
        <CircleSlashIcon />
        <AlertTitle>Cannot be added from here</AlertTitle>
        <AlertDescription>
          {options.length === 0 && <p>Its entry does not say how it is run.</p>}
          {options.map(({ index, target, problem }) => (
            <p key={index} className="break-words">
              {options.length > 1 && target && (
                <code className="break-all font-mono text-xs">{target}: </code>
              )}
              {problem}
            </p>
          ))}
        </AlertDescription>
      </Alert>
    )
  }
  const isName = ItemName.safeParse(name).success
  // The text of the file follows the name while it is typed.
  const made = serverFrom(entry, option.index, {
    name: isName ? name : "server",
    include: new Set(include),
  })
  const add = async () => {
    setRefusal(null)
    const { index } = option
    const change = { entry: server.name, version, option: index, include, name }
    setRefusal(await attempt({ do: "add-server", ...change }))
  }
  return (
    <>
      {options.length > 1 && (
        <Options
          options={options}
          chosen={option.index}
          onChoose={(next) => {
            setIndex(next)
            setInclude([])
          }}
        />
      )}
      <NameField
        name={name}
        isName={isName}
        onChange={(next) => {
          setName(next)
          setRefusal(null)
        }}
      />
      {option.choices.length > 0 && (
        <Choices
          choices={option.choices}
          chosen={include}
          onChange={setInclude}
        />
      )}
      {made && (
        <>
          <Needs needs={made.needs} />
          <Frame stacked spacing="sm">
            <FrameHeader>
              <FrameTitle>
                <h3>What goes into your bag</h3>
              </FrameTitle>
              <FrameDescription className="break-all font-mono text-xs">
                mcp/{isName ? name : "…"}.json
              </FrameDescription>
            </FrameHeader>
            <FramePanel className="p-0">
              <CodeBlock
                code={canonicalJson(made.server)}
                language="json"
                defaultWrap
                variant="ghost"
                label="What goes into your bag"
              />
            </FramePanel>
          </Frame>
        </>
      )}
      <div className="flex flex-col items-start gap-2">
        {refusal && (
          <p role="alert" className="text-destructive text-sm">
            {refusal}
          </p>
        )}
        <ProgressButton
          type="button"
          busy={busy}
          disabled={blocked || bag.readOnly || !isName || !made}
          title={bag.readOnly ? "Read-only on your plan" : undefined}
          onClick={add}
        >
          Add to bag
        </ProgressButton>
      </div>
    </>
  )
}

function Options({
  options,
  chosen,
  onChoose,
}: {
  options: RunOption[]
  chosen: number
  onChoose: (index: number) => void
}) {
  const id = useId()
  return (
    <FieldSet>
      <FieldLegend variant="label">How it runs</FieldLegend>
      <RadioGroup
        value={String(chosen)}
        onValueChange={(next) => onChoose(Number(next))}
      >
        {options.map(({ index, kind, target, problem }) => (
          <Field
            key={index}
            orientation="horizontal"
            data-disabled={problem !== null}
          >
            <RadioGroupItem
              value={String(index)}
              id={`${id}-${index}`}
              disabled={problem !== null}
            />
            <FieldContent>
              <FieldLabel htmlFor={`${id}-${index}`} className="font-normal">
                {RUN_KINDS[kind]}
              </FieldLabel>
              <FieldDescription className="break-all text-xs">
                {problem ?? target}
              </FieldDescription>
            </FieldContent>
          </Field>
        ))}
      </RadioGroup>
    </FieldSet>
  )
}

function NameField({
  name,
  isName,
  onChange,
}: {
  name: string
  isName: boolean
  onChange: (name: string) => void
}) {
  const id = useId()
  return (
    <Field data-invalid={!isName}>
      <FieldLabel htmlFor={id}>Name in your bag</FieldLabel>
      <Input
        id={id}
        value={name}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={!isName}
        aria-describedby={`${id}-hint`}
        onChange={(event) => onChange(event.target.value)}
      />
      {isName ? (
        <FieldDescription id={`${id}-hint`}>
          Your agents show it under this name.
        </FieldDescription>
      ) : (
        <FieldError id={`${id}-hint`}>
          Use small letters, digits and single hyphens, such as github.
        </FieldError>
      )}
    </Field>
  )
}

function Choices({
  choices,
  chosen,
  onChange,
}: {
  choices: Choice[]
  chosen: string[]
  onChange: (ids: string[]) => void
}) {
  const id = useId()
  return (
    <FieldSet>
      <FieldLegend variant="label">Optional settings</FieldLegend>
      <FieldDescription>
        Tick what you want to set. The rest is left out.
      </FieldDescription>
      <div className="flex max-h-72 flex-col gap-3 overflow-y-auto rounded-lg border p-3">
        {choices.map(({ id: key, label, description }) => (
          <Field key={key} orientation="horizontal">
            <Checkbox
              id={`${id}-${key}`}
              checked={chosen.includes(key)}
              onCheckedChange={(isOn) =>
                onChange(
                  isOn
                    ? [...chosen, key]
                    : chosen.filter((each) => each !== key)
                )
              }
            />
            <FieldContent>
              <FieldLabel
                htmlFor={`${id}-${key}`}
                className="break-all font-mono text-xs"
              >
                {label}
              </FieldLabel>
              {description && (
                <FieldDescription className="break-words text-xs">
                  {description}
                </FieldDescription>
              )}
            </FieldContent>
          </Field>
        ))}
      </div>
    </FieldSet>
  )
}

/** The variables that each machine must have before the server works. */
function Needs({ needs }: { needs: Need[] }) {
  if (needs.length === 0) return null
  return (
    <Frame stacked spacing="sm">
      <FrameHeader>
        <FrameTitle>
          <h3>Set these on each machine</h3>
        </FrameTitle>
        <FrameDescription>
          As environment variables with these names. Only this server uses them,
          and their values never come to us.
        </FrameDescription>
      </FrameHeader>
      {needs.map(({ variable, description, secret }) => (
        <FramePanel key={variable} className="flex flex-col gap-0.5 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <code className="break-all font-mono text-sm">{variable}</code>
            {secret && <Badge variant="outline">Secret</Badge>}
          </div>
          {description && (
            <p className="break-words text-muted-foreground text-sm">
              {description}
            </p>
          )}
        </FramePanel>
      ))}
    </Frame>
  )
}
