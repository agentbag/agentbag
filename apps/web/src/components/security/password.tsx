import { useQueryClient } from "@tanstack/react-query"
import { useRouter } from "@tanstack/react-router"
import { toast } from "sonner"
import { z } from "zod"
import { formProps, showProblem, useAppForm } from "@/components/form"
import { FramePanel } from "@/components/reui/frame"
import { authClient } from "@/lib/auth-client"
import { ask } from "@/lib/problem"
import { CurrentPassword, newPassword } from "@/lib/schemas"
import { Section } from "./section"

export function PasswordSection({
  email,
  minLength,
}: {
  email: string
  minLength: number
}) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const form = useAppForm({
    defaultValues: { currentPassword: "", newPassword: "" },
    validators: {
      onSubmit: z.object({
        currentPassword: CurrentPassword,
        newPassword: newPassword(minLength),
      }),
    },
    canSubmitWhenInvalid: true,
    onSubmit: async ({ value, formApi }) => {
      const { problem } = await ask(
        authClient.changePassword({ ...value, revokeOtherSessions: true })
      )
      if (problem?.code === "INVALID_PASSWORD") {
        return showProblem(formApi, { ...problem, field: "currentPassword" })
      }
      if (problem) return showProblem(formApi, problem)
      formApi.reset()
      toast.success("Password changed", {
        description: "Your other browsers were signed out.",
      })
      await router.invalidate({ sync: true })
      void queryClient.invalidateQueries({ queryKey: ["sessions"] })
    },
  })

  return (
    <Section
      title={<h2>Password</h2>}
      description="Changing it signs out your other browsers."
    >
      <FramePanel>
        <form {...formProps(form)}>
          <form.AppForm>
            {/* Tells a password manager which account this is. */}
            <input
              type="email"
              name="email"
              autoComplete="username"
              value={email}
              readOnly
              hidden
            />
            <div className="grid gap-5 sm:grid-cols-2 sm:gap-4">
              <form.AppField name="currentPassword">
                {(field) => (
                  <field.PasswordField
                    label="Current password"
                    autoComplete="current-password"
                  />
                )}
              </form.AppField>
              <form.AppField name="newPassword">
                {(field) => (
                  <field.PasswordField
                    label="New password"
                    hint={`At least ${minLength} characters.`}
                    autoComplete="new-password"
                  />
                )}
              </form.AppField>
            </div>
            <form.FormProblem />
            <form.SubmitButton className="self-start">
              Change password
            </form.SubmitButton>
          </form.AppForm>
        </form>
      </FramePanel>
    </Section>
  )
}
