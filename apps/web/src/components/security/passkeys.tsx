import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@workspace/ui/components/alert-dialog"
import { Button } from "@workspace/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog"
import { KeyRoundIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import { z } from "zod"
import { useConfirmIdentity } from "@/components/auth/confirm-identity"
import {
  formProps,
  ProgressButton,
  showProblem,
  useAppForm,
} from "@/components/form"
import { FramePanel } from "@/components/reui/frame"
import { WhileOpen } from "@/components/while-open"
import { authClient } from "@/lib/auth-client"
import { describeBrowser } from "@/lib/describe-browser"
import { formatDay } from "@/lib/format"
import { ask, needsSignIn, type Problem } from "@/lib/problem"
import { activityQuery, passkeysQuery } from "@/lib/queries"
import { Row, RowSkeleton, RowsProblem, Section } from "./section"

type Passkey = { id: string; name?: string | null; createdAt?: Date | null }

const nameOf = ({ name }: Passkey) => name || "Passkey"

export function PasskeysSection() {
  const { data: passkeys, error, refetch } = useQuery(passkeysQuery)
  const [open, setOpen] = useState<
    | { what: "add" }
    | { what: "rename"; passkey: Passkey }
    | { what: "remove"; passkey: Passkey }
    | null
  >(null)
  const close = () => setOpen(null)

  return (
    <Section
      title={<h2>Passkeys</h2>}
      description="Sign in with your fingerprint, face or device PIN."
      action={
        <Button
          type="button"
          variant="outline"
          onClick={() => setOpen({ what: "add" })}
        >
          <PlusIcon data-icon="inline-start" />
          Add
        </Button>
      }
    >
      {error && !passkeys && (
        <RowsProblem
          message={error.message}
          action="Try again"
          onAction={() => void refetch()}
        />
      )}
      {!error && !passkeys && <RowSkeleton />}
      {passkeys?.length === 0 && (
        // As high as the row that loads, so nothing below it moves.
        <FramePanel className="flex min-h-15 items-center py-2 text-muted-foreground text-sm">
          No passkeys yet. With one you sign in without a password or code.
        </FramePanel>
      )}
      {passkeys?.map((passkey) => (
        <Row
          key={passkey.id}
          icon={<KeyRoundIcon />}
          title={<span className="break-words">{nameOf(passkey)}</span>}
          meta={
            passkey.createdAt &&
            `Added ${formatDay(new Date(passkey.createdAt))}`
          }
        >
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`Rename ${nameOf(passkey)}`}
            onClick={() => setOpen({ what: "rename", passkey })}
          >
            <PencilIcon />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`Remove ${nameOf(passkey)}`}
            onClick={() => setOpen({ what: "remove", passkey })}
          >
            <Trash2Icon />
          </Button>
        </Row>
      ))}

      <Dialog
        open={open?.what === "add" || open?.what === "rename"}
        onOpenChange={(next) => !next && close()}
      >
        <DialogContent>
          <WhileOpen open={open?.what === "add" || open?.what === "rename"}>
            {open?.what === "rename" ? (
              <RenamePasskey passkey={open.passkey} onClose={close} />
            ) : (
              <AddPasskey onClose={close} />
            )}
          </WhileOpen>
        </DialogContent>
      </Dialog>
      <RemovePasskey
        passkey={open?.what === "remove" ? open.passkey : null}
        onClose={close}
      />
    </Section>
  )
}

function useRefreshPasskeys() {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: activityQuery.queryKey })
    return queryClient.invalidateQueries({ queryKey: ["passkeys"] })
  }
}

function AddPasskey({ onClose }: { onClose: () => void }) {
  const confirmIdentity = useConfirmIdentity()
  const refresh = useRefreshPasskeys()

  const add = async (name: string) => {
    const answer = await ask(authClient.passkey.addPasskey({ name }))
    if (!answer.problem) {
      await refresh()
      toast.success("Passkey added")
    }
    return answer.problem
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Add a passkey</DialogTitle>
        <DialogDescription>
          Name it after this device. Your browser asks for the rest.
        </DialogDescription>
      </DialogHeader>
      <PasskeyNameForm
        name={describeBrowser(navigator.userAgent)}
        submitLabel="Continue"
        onSubmit={async (name) => {
          const problem = await add(name)
          if (!problem || !needsSignIn(problem)) return problem
          // One window at a time: this one gives way to the password.
          onClose()
          if (!(await confirmIdentity())) return null
          const second = await add(name)
          if (second)
            toast.error("No passkey added", { description: second.message })
          return null
        }}
        onDone={onClose}
      />
    </>
  )
}

function RenamePasskey({
  passkey,
  onClose,
}: {
  passkey: Passkey
  onClose: () => void
}) {
  const refresh = useRefreshPasskeys()
  return (
    <>
      <DialogHeader>
        <DialogTitle>Rename passkey</DialogTitle>
      </DialogHeader>
      <PasskeyNameForm
        name={nameOf(passkey)}
        submitLabel="Save"
        onSubmit={async (name) => {
          const { problem } = await ask(
            authClient.passkey.updatePasskey({ id: passkey.id, name })
          )
          if (!problem) await refresh()
          return problem
        }}
        onDone={onClose}
      />
    </>
  )
}

function PasskeyNameForm({
  name,
  submitLabel,
  onSubmit,
  onDone,
}: {
  name: string
  submitLabel: string
  onSubmit: (name: string) => Promise<Problem | null>
  onDone: () => void
}) {
  const form = useAppForm({
    defaultValues: { name },
    validators: {
      onSubmit: z.object({
        name: z
          .string()
          .trim()
          .min(1, "Enter a name.")
          .max(60, "Use at most 60 characters."),
      }),
    },
    canSubmitWhenInvalid: true,
    onSubmit: async ({ value, formApi }) => {
      const problem = await onSubmit(value.name.trim())
      if (problem) return showProblem(formApi, problem)
      onDone()
    },
  })
  return (
    <form {...formProps(form)}>
      <form.AppForm>
        <form.AppField name="name">
          {(field) => (
            <field.TextField label="Name" autoComplete="off" autoFocus />
          )}
        </form.AppField>
        <form.FormProblem />
        <form.SubmitButton>{submitLabel}</form.SubmitButton>
      </form.AppForm>
    </form>
  )
}

function RemovePasskey({
  passkey,
  onClose,
}: {
  passkey: Passkey | null
  onClose: () => void
}) {
  const refresh = useRefreshPasskeys()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<Problem | null>(null)

  const close = () => {
    setProblem(null)
    onClose()
  }
  const remove = async ({ id }: Passkey) => {
    setBusy(true)
    const answer = await ask(authClient.passkey.deletePasskey({ id }))
    if (!answer.problem) await refresh()
    setBusy(false)
    setProblem(answer.problem)
    if (!answer.problem) close()
  }

  return (
    <AlertDialog
      open={passkey !== null}
      onOpenChange={(next) => !next && !busy && close()}
    >
      <AlertDialogContent>
        <WhileOpen open={passkey !== null}>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this passkey?</AlertDialogTitle>
            <AlertDialogDescription>
              {passkey && nameOf(passkey)} no longer signs you in. Delete it
              from your device or password manager as well.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {problem && (
            <p role="alert" className="text-destructive text-sm">
              {problem.message}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Keep it</AlertDialogCancel>
            <ProgressButton
              type="button"
              variant="destructive"
              busy={busy}
              onClick={() => passkey && remove(passkey)}
            >
              Remove
            </ProgressButton>
          </AlertDialogFooter>
        </WhileOpen>
      </AlertDialogContent>
    </AlertDialog>
  )
}
