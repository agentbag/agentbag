import { useQueryClient } from "@tanstack/react-query"
import { Button } from "@workspace/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog"
import { Spinner } from "@workspace/ui/components/spinner"
import { useState } from "react"
import { toast } from "sonner"
import { z } from "zod"
import { useConfirmIdentity } from "@/components/auth/confirm-identity"
import {
  BILLING_KEY,
  readBillingAhead,
  readBillingFirst,
  usePaidPlan,
} from "@/components/billing/door"
import { ButtonLink } from "@/components/button-link"
import { formProps, ProgressButton, useAppForm } from "@/components/form"
import { FramePanel } from "@/components/reui/frame"
import { WhileOpen } from "@/components/while-open"
import { BILLING_PATH } from "@/lib/billing-path"
import { onIntent } from "@/lib/on-intent"
import { useServer } from "@/lib/server-info"
import { useAction } from "@/lib/use-action"
import type { DeleteOutcome } from "@/server/auth/delete-account"
import { currentSession, deleteAccount } from "@/server/functions/account"
import { Section } from "./section"

type Kept = Exclude<DeleteOutcome, { status: "deleted" }>

const REFUSED: Record<Kept["status"], string> = {
  sign_in_required: "Your sign-in is too old. Start again.",
  not_confirmed: "The address is not the one of this account.",
  payments_go_on:
    "We could not make sure at Whop that nothing more is charged. Try again in a few minutes.",
  failed: "Something went wrong on our side. Try again in a few minutes.",
}

const isKept = (answer: unknown): answer is Kept =>
  typeof answer === "object" &&
  answer !== null &&
  "status" in answer &&
  String(answer.status) in REFUSED

type Step =
  | "ask"
  | "deleting"
  | "deleted"
  /** No answer came, and the account was still there when we looked. */
  | "unsure"
  /** The account is there, and Whop has stopped its payments already. */
  | { kept: Kept }

export function DeleteAccountSection({ email }: { email: string }) {
  const act = useAction()
  const queryClient = useQueryClient()
  const confirmIdentity = useConfirmIdentity()
  const [step, setStep] = useState<Step | null>(null)

  const ask = async () => {
    // Before the window opens, which would grow by the sentence about the plan.
    await readBillingFirst(queryClient)
    setStep("ask")
  }
  /** Without an account there is no session, whatever became of the answer. */
  const look = async () => {
    const seen = await act(currentSession())
    if (seen && seen.answer === null) return setStep("deleted")
    // Whoever closed the window meanwhile does not get it back for this.
    setStep((now) => now && "unsure")
  }
  const remove = async (typed: string) => {
    // One window at a time: this one gives way to the password.
    setStep(null)
    const reason = "Enter your password to delete your account."
    if (!(await confirmIdentity(reason))) return
    setStep("deleting")
    const done = await act(deleteAccount({ data: { email: typed } }))
    const answer: unknown = done?.answer
    if (done?.answer?.status === "deleted") return setStep("deleted")
    void queryClient.invalidateQueries({ queryKey: BILLING_KEY })
    if (!isKept(answer)) return look()
    if (answer.stopped) return setStep({ kept: answer })
    setStep(null)
    toast.error("Nothing was deleted", { description: REFUSED[answer.status] })
  }
  const canClose = step !== "deleting" && step !== "deleted"
  return (
    <Section
      title={<h2>Delete account</h2>}
      description="For good, with everything in it."
      action={
        <Button
          type="button"
          variant="destructive"
          onClick={ask}
          {...onIntent(() => readBillingAhead(queryClient))}
        >
          Delete
        </Button>
      }
    >
      <FramePanel className="text-muted-foreground text-sm">
        Your bags, their history and your machines go with it. The files on your
        machines stay as they are.
      </FramePanel>
      <Dialog
        open={step !== null}
        onOpenChange={(next) => !next && canClose && setStep(null)}
      >
        <DialogContent showCloseButton={canClose}>
          <WhileOpen open={step !== null}>
            {step === "ask" && <Ask email={email} onConfirmed={remove} />}
            {step === "deleting" && (
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <Spinner aria-hidden="true" role="presentation" />
                  Deleting your account
                </DialogTitle>
                <DialogDescription>This takes a few seconds.</DialogDescription>
              </DialogHeader>
            )}
            {step === "unsure" && <Unsure onCheck={look} />}
            {typeof step === "object" && step && <PaymentsStopped {...step} />}
            {step === "deleted" && (
              <>
                <DialogHeader>
                  <DialogTitle>Your account is deleted</DialogTitle>
                  <DialogDescription>
                    You are signed out here and on every machine.
                  </DialogDescription>
                </DialogHeader>
                <Button
                  type="button"
                  // A new page load leaves nothing of the account in memory.
                  onClick={() => window.location.assign("/")}
                >
                  Done
                </Button>
              </>
            )}
          </WhileOpen>
        </DialogContent>
      </Dialog>
    </Section>
  )
}

function Unsure({ onCheck }: { onCheck: () => Promise<void> }) {
  const { selfHosted } = useServer()
  const [busy, setBusy] = useState(false)
  return (
    <>
      <DialogHeader className="pe-8">
        <DialogTitle>We could not tell whether it worked</DialogTitle>
        <DialogDescription>
          Check again in a moment.
          {!selfHosted &&
            " A plan you pay for may be cancelled already: Billing shows that."}
        </DialogDescription>
      </DialogHeader>
      <ProgressButton
        type="button"
        busy={busy}
        onClick={async () => {
          setBusy(true)
          await onCheck()
          setBusy(false)
        }}
      >
        Check again
      </ProgressButton>
    </>
  )
}

function PaymentsStopped({ kept: { status, stopped } }: { kept: Kept }) {
  return (
    <>
      <DialogHeader className="pe-8">
        <DialogTitle>Your account was not deleted</DialogTitle>
        <DialogDescription>
          {REFUSED[status]}{" "}
          {stopped === "plan"
            ? "Whop has stopped your payments already, and your plan has ended."
            : "Whop has stopped your payments already, so your plan ends with the paid time. To keep it, press Resume on Billing."}
        </DialogDescription>
      </DialogHeader>
      <ButtonLink to={BILLING_PATH}>Go to Billing</ButtonLink>
    </>
  )
}

function Ask({
  email,
  onConfirmed,
}: {
  email: string
  onConfirmed: (typed: string) => Promise<void>
}) {
  const paidPlan = usePaidPlan()
  const isTheirs = (typed: string) =>
    typed.trim().toLowerCase() === email.toLowerCase()
  const form = useAppForm({
    defaultValues: { email: "" },
    validators: {
      onSubmit: z.object({
        email: z.string().refine(isTheirs, "Type the address as shown above."),
      }),
    },
    canSubmitWhenInvalid: true,
    onSubmit: ({ value }) => onConfirmed(value.email),
  })
  return (
    <>
      <DialogHeader>
        <DialogTitle>Delete your account?</DialogTitle>
        <DialogDescription>
          This deletes your account, all its bags with their history, its
          machines and its public page. Nobody can bring them back.
          {paidPlan &&
            ` ${paidPlan} is cancelled first, and the paid time that is left is lost.`}
        </DialogDescription>
      </DialogHeader>
      <p className="text-sm">
        To confirm, type{" "}
        <strong className="break-all font-medium">{email}</strong>
      </p>
      <form {...formProps(form)}>
        <form.AppForm>
          <form.AppField name="email">
            {(field) => (
              <field.TextField
                label="Your email"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                autoFocus
              />
            )}
          </form.AppField>
          <form.SubmitButton variant="destructive">
            Delete everything
          </form.SubmitButton>
        </form.AppForm>
      </form>
    </>
  )
}
