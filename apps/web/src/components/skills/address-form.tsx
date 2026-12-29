import { useMutation } from "@tanstack/react-query"
import { isRedirect } from "@tanstack/react-router"
import { Button } from "@workspace/ui/components/button"
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@workspace/ui/components/field"
import { Input } from "@workspace/ui/components/input"
import { CircleAlertIcon, FolderIcon } from "lucide-react"
import { useId, useState } from "react"
import { plural, skillRefusalText } from "@/components/bag/text"
import { ProgressButton } from "@/components/form"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { FramePanel } from "@/components/reui/frame"
import { Section } from "@/components/security/section"
import { useSignInAgain } from "@/lib/sign-in-again"
import { skillAtAddress } from "@/server/functions/skills"
import type { AddressAnswer, AddressSkill } from "@/server/services/skills"

const HINT =
  "The folder of the skill in a public repository. A branch with a slash in its name does not work: use a commit instead."

/** Reads a skill at an address on GitHub and hands it on to be looked at. */
export function AddressForm({
  onFound,
}: {
  onFound: (skill: AddressSkill) => void
}) {
  const [address, setAddress] = useState("")
  const id = useId()
  const signInAgain = useSignInAgain()
  const { mutate, data, error, isPending } = useMutation({
    mutationFn: (address: string) => skillAtAddress({ data: { address } }),
    onSuccess: (answer) => {
      if (answer.status === "found") onFound(answer.skill)
    },
    onError: (error) => {
      if (isRedirect(error)) void signInAgain()
    },
  })
  const read = (wanted: string) => {
    setAddress(wanted)
    mutate(wanted)
  }
  return (
    <Section
      title={<h2>GitHub address</h2>}
      description="You see all of the skill before it is added."
    >
      <FramePanel>
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            if (address.trim() && !isPending) read(address.trim())
          }}
        >
          <Field>
            <FieldLabel htmlFor={id}>Address</FieldLabel>
            <div className="flex flex-wrap gap-2">
              <Input
                id={id}
                className="min-w-48 flex-1"
                type="url"
                autoComplete="off"
                spellCheck={false}
                maxLength={2000}
                placeholder="https://github.com/owner/repository/tree/main/skills/name"
                aria-describedby={`${id}-hint`}
                value={address}
                onChange={(event) => setAddress(event.target.value)}
              />
              <ProgressButton
                type="submit"
                busy={isPending}
                disabled={!address.trim()}
              >
                Show skill
              </ProgressButton>
            </div>
            <FieldDescription id={`${id}-hint`}>{HINT}</FieldDescription>
          </Field>
        </form>
      </FramePanel>
      {error && !isRedirect(error) && (
        <Problem
          lines={["The server did not answer as it should. Try again."]}
        />
      )}
      {data && !isPending && <Answer answer={data} onRead={read} />}
    </Section>
  )
}

function Problem({ title, lines }: { title?: string; lines: string[] }) {
  return (
    <FramePanel>
      <Alert variant="destructive">
        <CircleAlertIcon />
        {title && <AlertTitle>{title}</AlertTitle>}
        <AlertDescription className="text-foreground">
          <ul>
            {lines.map((line) => (
              <li key={line} className="break-words">
                {line}
              </li>
            ))}
          </ul>
        </AlertDescription>
      </Alert>
    </FramePanel>
  )
}

function Answer({
  answer,
  onRead,
}: {
  answer: AddressAnswer
  onRead: (address: string) => void
}) {
  if (answer.status === "found") return null
  if (answer.status === "refused") {
    return <Problem lines={[skillRefusalText(answer.reason)]} />
  }
  if (answer.status === "problems") {
    return (
      <Problem title="This skill cannot be added" lines={answer.problems} />
    )
  }
  return (
    <>
      <FramePanel className="text-muted-foreground text-sm">
        This folder is not a skill itself, but holds{" "}
        {plural(answer.addresses.length, "skill")}. Choose one.
      </FramePanel>
      {answer.addresses.map(({ path, address }) => (
        <FramePanel
          key={path}
          className="flex items-center justify-between gap-3 py-2"
        >
          <span className="flex min-w-0 items-center gap-3">
            <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 break-all font-mono text-sm">{path}</span>
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={`Show ${path}`}
            onClick={() => onRead(address)}
          >
            Show
          </Button>
        </FramePanel>
      ))}
    </>
  )
}
