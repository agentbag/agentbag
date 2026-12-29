import { Button } from "@workspace/ui/components/button"
import { FieldSeparator } from "@workspace/ui/components/field"
import { KeyRoundIcon } from "lucide-react"
import { useEffect, useEffectEvent, useState } from "react"
import { z } from "zod"
import {
  formProps,
  ProgressButton,
  showCodeProblem,
  showProblem,
  useAppForm,
} from "@/components/form"
import { TextLink } from "@/components/text-link"
import { authClient } from "@/lib/auth-client"
import { ask, type Problem } from "@/lib/problem"
import { AuthenticatorCode, CurrentPassword, Email } from "@/lib/schemas"

export type SignInStep = "password" | "code"

type SignedIn = (userId: string) => Promise<void> | void

/**
 * Signs a person in: password or passkey, then the second step when the account
 * has one. The page and the "confirm it is you" window share it, so the step
 * lives with them and they choose the heading.
 */
export function SignInForm({
  step,
  onStep,
  onSignedIn,
  knownEmail,
  offerPasskey = true,
}: {
  step: SignInStep
  onStep: (step: SignInStep) => void
  onSignedIn: SignedIn
  /** The account that must confirm itself. Leaves the address out of the form. */
  knownEmail?: string
  offerPasskey?: boolean
}) {
  if (step === "code") {
    return (
      <SecondStep onSignedIn={onSignedIn} onBack={() => onStep("password")} />
    )
  }
  return (
    <>
      <PasswordStep
        knownEmail={knownEmail}
        onSignedIn={onSignedIn}
        onSecondStep={() => onStep("code")}
      />
      {offerPasskey && (
        <>
          <FieldSeparator className="*:data-[slot=field-separator-content]:bg-card">
            or
          </FieldSeparator>
          <PasskeyButton onSignedIn={onSignedIn} autoFill={!knownEmail} />
        </>
      )}
    </>
  )
}

function PasswordStep({
  knownEmail,
  onSignedIn,
  onSecondStep,
}: {
  knownEmail?: string
  onSignedIn: SignedIn
  onSecondStep: () => void
}) {
  const form = useAppForm({
    defaultValues: { email: knownEmail ?? "", password: "" },
    validators: {
      onSubmit: z.object({ email: Email, password: CurrentPassword }),
    },
    canSubmitWhenInvalid: true,
    onSubmit: async ({ value, formApi }) => {
      const { data, problem } = await ask(authClient.signIn.email(value))
      if (problem) {
        const known = knownEmail && problem.code === "INVALID_EMAIL_OR_PASSWORD"
        return showProblem(
          formApi,
          known
            ? { field: "password", message: "That password is wrong." }
            : problem
        )
      }
      if ("twoFactorRedirect" in data) return onSecondStep()
      await onSignedIn(data.user.id)
    },
  })

  return (
    <form {...formProps(form)}>
      <form.AppForm>
        {knownEmail ? (
          // Tells a password manager which account this is.
          <input
            type="email"
            name="email"
            autoComplete="username"
            value={knownEmail}
            readOnly
            hidden
          />
        ) : (
          <form.AppField name="email">
            {(field) => (
              <field.TextField
                label="Email"
                type="email"
                autoComplete="username webauthn"
                autoFocus
              />
            )}
          </form.AppField>
        )}
        <form.AppField name="password">
          {(field) => (
            <field.PasswordField
              label="Password"
              autoComplete="current-password"
              autoFocus={Boolean(knownEmail)}
              aside={
                !knownEmail && (
                  <TextLink to="/forgot-password">Forgot password?</TextLink>
                )
              }
            />
          )}
        </form.AppField>
        <form.FormProblem />
        <form.SubmitButton className="w-full">
          {knownEmail ? "Confirm" : "Sign in"}
        </form.SubmitButton>
      </form.AppForm>
    </form>
  )
}

function PasskeyButton({
  onSignedIn,
  autoFill,
}: {
  onSignedIn: SignedIn
  /** Also lists passkeys in the browser's suggestions for the email field. */
  autoFill: boolean
}) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<Problem | null>(null)

  const signIn = async (options?: { autoFill: true }) => {
    const answer = await ask(authClient.signIn.passkey(options))
    // Silence ends a suggestion nobody picked, and one the button replaced.
    if (answer.problem && options?.autoFill) return
    setProblem(answer.problem)
    if (answer.problem) return
    setBusy(true)
    await onSignedIn(answer.data.user.id)
  }

  const suggest = useEffectEvent(async () => {
    const supported =
      await window.PublicKeyCredential?.isConditionalMediationAvailable?.()
    if (supported) await signIn({ autoFill: true })
  })
  useEffect(() => {
    if (autoFill) void suggest()
  }, [autoFill])

  return (
    <div className="flex flex-col gap-2">
      <ProgressButton
        type="button"
        variant="outline"
        className="w-full"
        busy={busy}
        onClick={async () => {
          setBusy(true)
          await signIn()
          setBusy(false)
        }}
      >
        <KeyRoundIcon data-icon="inline-start" />
        {autoFill ? "Sign in with a passkey" : "Use a passkey"}
      </ProgressButton>
      {problem && (
        <p role="alert" className="text-center text-destructive text-sm">
          {problem.message}
        </p>
      )}
    </div>
  )
}

const START_AGAIN = new Set([
  "INVALID_TWO_FACTOR_COOKIE",
  "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE",
])

function SecondStep({
  onSignedIn,
  onBack,
}: {
  onSignedIn: SignedIn
  onBack: () => void
}) {
  const [method, setMethod] = useState<"app" | "backup">("app")
  const other = method === "app" ? "backup" : "app"
  const Method = method === "app" ? AppCode : BackupCode
  return (
    <>
      <Method onSignedIn={onSignedIn} />
      <div className="flex flex-wrap justify-between gap-2">
        <Button type="button" variant="ghost" onClick={onBack}>
          Back
        </Button>
        <Button type="button" variant="ghost" onClick={() => setMethod(other)}>
          {method === "app" ? "Use a backup code" : "Use your app"}
        </Button>
      </div>
    </>
  )
}

function codeProblem(problem: Problem): Problem {
  const wholeForm =
    START_AGAIN.has(problem.code ?? "") || !problem.code?.startsWith("INVALID")
  return wholeForm ? problem : { ...problem, field: "code" }
}

function AppCode({ onSignedIn }: { onSignedIn: SignedIn }) {
  const form = useAppForm({
    defaultValues: { code: "" },
    validators: { onSubmit: z.object({ code: AuthenticatorCode }) },
    canSubmitWhenInvalid: true,
    onSubmit: async ({ value, formApi }) => {
      const { data, problem } = await ask(
        authClient.twoFactor.verifyTotp(value)
      )
      if (problem) return showCodeProblem(formApi, codeProblem(problem))
      await onSignedIn(data.user.id)
    },
  })
  return (
    <form {...formProps(form)}>
      <form.AppForm>
        <form.AppField name="code">
          {(field) => (
            <field.CodeField
              label="Code from your authenticator app"
              autoFocus
            />
          )}
        </form.AppField>
        <form.FormProblem />
        <form.SubmitButton className="w-full">Continue</form.SubmitButton>
      </form.AppForm>
    </form>
  )
}

function BackupCode({ onSignedIn }: { onSignedIn: SignedIn }) {
  const form = useAppForm({
    defaultValues: { code: "" },
    validators: {
      onSubmit: z.object({
        code: z.string().trim().min(1, "Enter a backup code."),
      }),
    },
    canSubmitWhenInvalid: true,
    onSubmit: async ({ value, formApi }) => {
      const code = value.code.trim()
      const { data, problem } = await ask(
        authClient.twoFactor.verifyBackupCode({ code })
      )
      if (problem) return showProblem(formApi, codeProblem(problem))
      await onSignedIn(data.user.id)
    },
  })
  return (
    <form {...formProps(form)}>
      <form.AppForm>
        <form.AppField name="code">
          {(field) => (
            <field.TextField
              label="Backup code"
              hint="Each code works once."
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              className="font-mono"
              autoFocus
            />
          )}
        </form.AppField>
        <form.FormProblem />
        <form.SubmitButton className="w-full">Continue</form.SubmitButton>
      </form.AppForm>
    </form>
  )
}
