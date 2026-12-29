import { useStore } from "@tanstack/react-form"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Button } from "@workspace/ui/components/button"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@workspace/ui/components/field"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@workspace/ui/components/input-group"
import {
  RadioGroup,
  RadioGroupItem,
} from "@workspace/ui/components/radio-group"
import { Skeleton } from "@workspace/ui/components/skeleton"
import {
  BookOpenIcon,
  ExternalLinkIcon,
  type LucideIcon,
  PackageIcon,
  PlugIcon,
} from "lucide-react"
import { useId } from "react"
import { toast } from "sonner"
import { z } from "zod"
import { CodeSkeleton, LoadProblem } from "@/components/bag/parts"
import { CopyButton } from "@/components/copy-button"
import { formProps, showProblem, useAppForm } from "@/components/form"
import { Badge } from "@/components/reui/badge"
import { FramePanel } from "@/components/reui/frame"
import { Section } from "@/components/security/section"
import { BAG_KEY } from "@/lib/bag-queries"
import { Handle } from "@/lib/handles"
import { profilePreviewQuery } from "@/lib/profile-queries"
import { useServer } from "@/lib/server-info"
import { NO_ANSWER, useAction } from "@/lib/use-action"
import { type ProfileScreen, saveProfile } from "@/server/functions/profile"
import type { PublicContents } from "@/server/services/profile"

/** The choice that shows no bag. */
const NONE = "none"

const Typed = z.string().trim().toLowerCase().pipe(Handle)

export function PublicPage({ screen }: { screen: ProfileScreen }) {
  const act = useAction()
  const queryClient = useQueryClient()
  const form = useAppForm({
    defaultValues: { handle: screen.handle ?? "", bag: screen.bagId ?? NONE },
    validators: { onSubmit: z.object({ handle: Typed, bag: z.string() }) },
    canSubmitWhenInvalid: true,
    onSubmit: async ({ value, formApi }) => {
      const handle = Typed.parse(value.handle)
      const bagId = value.bag === NONE ? null : value.bag
      const done = await act(saveProfile({ data: { handle, bagId } }))
      if (!done) return showProblem(formApi, { message: NO_ANSWER })
      const { answer } = done
      if (answer.status === "refused") {
        const { message } = answer
        return showProblem(formApi, { message, field: "handle" })
      }
      await queryClient.invalidateQueries({ queryKey: BAG_KEY })
      if (answer.status === "no_bag") {
        const message = "This bag is not there any more. Choose another one."
        return showProblem(formApi, { message })
      }
      formApi.reset({ handle, bag: value.bag })
      toast.success(bagId ? "Your page is public" : "Your page is off")
    },
  })
  const chosen = useStore(form.store, ({ values }) => values.bag)
  const isPublic = screen.handle !== null && screen.bagId !== null
  return (
    <>
      <Section
        title={
          <>
            <h2>Your page</h2>
            <Badge variant={isPublic ? "success-light" : "outline"}>
              {isPublic ? "Public" : "Off"}
            </Badge>
          </>
        }
        description="Anybody with the address can see it."
      >
        {isPublic && <Address handle={screen.handle ?? ""} />}
        <FramePanel>
          <form {...formProps(form)}>
            <form.AppForm>
              <form.AppField name="handle">
                {(field) => (
                  <HandleField
                    value={field.state.value}
                    errors={field.state.meta.errors}
                    onChange={field.handleChange}
                  />
                )}
              </form.AppField>
              <form.AppField name="bag">
                {(field) => (
                  <BagField
                    bags={screen.bags}
                    value={field.state.value}
                    onChange={field.handleChange}
                  />
                )}
              </form.AppField>
              <form.FormProblem />
              <form.SubmitButton className="self-start">Save</form.SubmitButton>
            </form.AppForm>
          </form>
        </FramePanel>
      </Section>
      <Visible bagId={chosen === NONE ? null : chosen} />
    </>
  )
}

function Address({ handle }: { handle: string }) {
  const site = useServer().address
  const address = `${new URL(site).host}/${handle}`
  return (
    <FramePanel className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2">
      <span className="min-w-0 break-all font-mono text-sm">{address}</span>
      <div className="flex gap-2">
        <CopyButton text={`${site}/${handle}`} label="Copy the address" />
        <Button
          variant="outline"
          nativeButton={false}
          render={
            // Public pages are not part of the signed-in app.
            <a href={`/${handle}`} target="_blank" rel="noopener" />
          }
        >
          Open
          <ExternalLinkIcon data-icon="inline-end" />
        </Button>
      </div>
    </FramePanel>
  )
}

function HandleField({
  value,
  errors,
  onChange,
}: {
  value: string
  errors: ({ message?: string } | undefined)[]
  onChange: (value: string) => void
}) {
  const id = useId()
  const site = useServer().address
  const invalid = errors.length > 0
  return (
    <Field data-invalid={invalid}>
      <FieldLabel htmlFor={id}>Address</FieldLabel>
      <InputGroup>
        <InputGroupAddon>
          <InputGroupText>{new URL(site).host}/</InputGroupText>
        </InputGroupAddon>
        <InputGroupInput
          id={id}
          name="handle"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="your-name"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={invalid}
          aria-describedby={`${id}-about`}
        />
      </InputGroup>
      {invalid ? (
        <FieldError id={`${id}-about`} errors={errors} />
      ) : (
        <FieldDescription id={`${id}-about`}>
          3 to 30 lower-case letters, digits and hyphens. When you change it,
          the old address stops working.
        </FieldDescription>
      )}
    </Field>
  )
}

function BagField({
  bags,
  value,
  onChange,
}: {
  bags: ProfileScreen["bags"]
  value: string
  onChange: (value: string) => void
}) {
  const id = useId()
  const choices = [
    { id: NONE, name: "None", about: "The page is off." },
    ...bags.map((bag) => ({ ...bag, about: "" })),
  ]
  return (
    <FieldSet>
      <FieldLegend variant="label">Bag to show</FieldLegend>
      <RadioGroup
        value={value}
        onValueChange={(next) => onChange(String(next))}
        aria-label="Bag to show"
        className="gap-0"
      >
        {choices.map((choice) => (
          <FieldLabel
            key={choice.id}
            htmlFor={`${id}-${choice.id}`}
            className="w-full cursor-pointer items-center gap-3 py-1.5 has-data-checked:bg-transparent max-md:min-h-11 dark:has-data-checked:bg-transparent"
          >
            <RadioGroupItem value={choice.id} id={`${id}-${choice.id}`} />
            {/* A field set is as wide as its longest word, unless that breaks. */}
            <span className="wrap-anywhere min-w-0">{choice.name}</span>
            {choice.about && (
              <span className="font-normal text-muted-foreground">
                {choice.about}
              </span>
            )}
          </FieldLabel>
        ))}
      </RadioGroup>
    </FieldSet>
  )
}

/** Exactly what the public page gets, for the bag that is chosen now. */
function Visible({ bagId }: { bagId: string | null }) {
  return (
    <Section
      title={<h2>What everybody can see</h2>}
      description="This, and nothing else of the bag."
    >
      {bagId ? (
        <Preview bagId={bagId} />
      ) : (
        <FramePanel className="text-muted-foreground text-sm">
          Nothing. Choose a bag to see what its page would show.
        </FramePanel>
      )}
      <FramePanel className="text-muted-foreground text-sm">
        Never shown: instructions, hooks, memory, plugins, the commands and
        variables of MCP servers, and what is in your files.
      </FramePanel>
    </Section>
  )
}

function Preview({ bagId }: { bagId: string }) {
  const { data, error, refetch } = useQuery(profilePreviewQuery(bagId))
  if (error && !data) {
    return (
      <FramePanel>
        <LoadProblem error={error} what="The preview" onRetry={refetch} />
      </FramePanel>
    )
  }
  if (data === undefined) {
    return (
      <FramePanel className="p-0">
        <CodeSkeleton />
      </FramePanel>
    )
  }
  if (!data) {
    return (
      <FramePanel className="text-muted-foreground text-sm">
        This bag is not there any more.
      </FramePanel>
    )
  }
  return <Contents contents={data} />
}

function Contents({
  contents: { skills, moreSkills, packs, mcpServers, moreMcpServers },
}: {
  contents: PublicContents
}) {
  if (skills.length + packs.length + mcpServers.length === 0) {
    return (
      <FramePanel className="text-muted-foreground text-sm">
        This bag has no skills, packs or MCP servers yet, so its page is empty.
      </FramePanel>
    )
  }
  return (
    <>
      <Kind
        title="Skills"
        icon={BookOpenIcon}
        items={skills.map(({ name, description, pack }) => ({
          name,
          about: [description, pack && `From ${pack}`],
        }))}
        more={moreSkills}
      />
      <Kind title="Packs" icon={PackageIcon} items={packs} />
      <Kind
        title="MCP servers"
        icon={PlugIcon}
        items={mcpServers}
        more={moreMcpServers}
      />
    </>
  )
}

function Kind({
  title,
  icon: Icon,
  items,
  more = 0,
}: {
  title: string
  icon: LucideIcon
  items: { name: string; about?: (string | null)[] }[]
  /** How many the page counts without naming them. */
  more?: number
}) {
  if (items.length === 0) return null
  return (
    <FramePanel className="flex flex-col gap-3">
      <h3 className="flex items-center gap-2 font-medium text-sm">
        <Icon className="size-4 text-muted-foreground" />
        {title}
        <Badge variant="outline" className="tabular-nums">
          {items.length + more}
        </Badge>
      </h3>
      <ul aria-label={title} className="flex flex-col gap-3 ps-6">
        {items.map(({ name, about = [] }, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: two may share a name
          <li key={`${name} ${index}`} className="flex flex-col gap-0.5">
            <span className="break-words text-sm">{name}</span>
            {about.map(
              (line) =>
                line && (
                  <span
                    key={line}
                    className="break-words text-muted-foreground text-xs"
                  >
                    {line}
                  </span>
                )
            )}
          </li>
        ))}
      </ul>
      {more > 0 && (
        <p className="ps-6 text-muted-foreground text-xs">
          and {more.toLocaleString("en-US")} more
        </p>
      )}
    </FramePanel>
  )
}

export function PublicPageSkeleton() {
  return (
    <div role="status" aria-label="Loading">
      <Section
        title={<h2>Your page</h2>}
        description="Anybody with the address can see it."
      >
        <FramePanel className="flex flex-col gap-5">
          <div className="flex flex-col gap-2">
            <Skeleton className="h-5 w-16" />
            <Skeleton className="h-8 w-full max-md:h-11" />
            <Skeleton className="my-0.5 h-4 w-full sm:w-4/5" />
          </div>
          <div className="flex flex-col gap-2">
            <Skeleton className="h-5 w-24" />
            <Skeleton className="my-1.5 h-5 w-40" />
            <Skeleton className="my-1.5 h-5 w-32" />
          </div>
          <Skeleton className="h-8 w-14 max-md:h-11" />
        </FramePanel>
      </Section>
    </div>
  )
}
