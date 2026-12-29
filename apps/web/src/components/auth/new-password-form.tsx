import { z } from "zod"
import { formProps, showProblem, useAppForm } from "@/components/form"
import { authClient } from "@/lib/auth-client"
import { ask } from "@/lib/problem"
import { newPassword } from "@/lib/schemas"

/** The form behind a mailed link: one new password, sent with the link's token. */
export function NewPasswordForm({
  token,
  minLength,
  submitLabel,
  onDone,
  onLinkOver,
}: {
  token: string
  minLength: number
  submitLabel: string
  onDone: () => Promise<void> | void
  /** The link expired or was used before. */
  onLinkOver: () => void
}) {
  const form = useAppForm({
    defaultValues: { password: "" },
    validators: { onSubmit: z.object({ password: newPassword(minLength) }) },
    canSubmitWhenInvalid: true,
    onSubmit: async ({ value, formApi }) => {
      const { problem } = await ask(
        authClient.resetPassword({ newPassword: value.password, token })
      )
      if (problem?.code === "INVALID_TOKEN") return onLinkOver()
      if (problem?.code?.startsWith("PASSWORD_")) {
        return showProblem(formApi, { ...problem, field: "password" })
      }
      if (problem) return showProblem(formApi, problem)
      await onDone()
    },
  })
  return (
    <form {...formProps(form)}>
      <form.AppForm>
        <form.AppField name="password">
          {(field) => (
            <field.PasswordField
              label="New password"
              hint={`At least ${minLength} characters.`}
              autoComplete="new-password"
              autoFocus
            />
          )}
        </form.AppField>
        <form.FormProblem />
        <form.SubmitButton className="w-full">{submitLabel}</form.SubmitButton>
      </form.AppForm>
    </form>
  )
}
