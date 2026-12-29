import { createFileRoute } from "@tanstack/react-router"
import { useState } from "react"
import { z } from "zod"
import { AuthCard } from "@/components/auth/auth-page"
import { Address, MailSent } from "@/components/auth/mail-sent"
import { formProps, showProblem, useAppForm } from "@/components/form"
import { TextLink } from "@/components/text-link"
import { authClient } from "@/lib/auth-client"
import { pageHead } from "@/lib/page-title"
import { ask } from "@/lib/problem"
import { Email } from "@/lib/schemas"
import { accountRules } from "@/server/functions/account"

export const Route = createFileRoute("/_auth/forgot-password")({
  loader: () => accountRules(),
  staleTime: Number.POSITIVE_INFINITY,
  head: pageHead("Reset password"),
  component: ForgotPassword,
})

async function requestMail(email: string) {
  const { problem } = await ask(authClient.requestPasswordReset({ email }))
  return problem
}

function ForgotPassword() {
  const { sendsMail } = Route.useLoaderData()
  const [sentTo, setSentTo] = useState<string | null>(null)
  const form = useAppForm({
    defaultValues: { email: "" },
    validators: { onSubmit: z.object({ email: Email }) },
    canSubmitWhenInvalid: true,
    onSubmit: async ({ value, formApi }) => {
      const problem = await requestMail(value.email)
      if (problem) return showProblem(formApi, problem)
      setSentTo(value.email)
    },
  })
  const footer = <TextLink to="/sign-in">Back to sign in</TextLink>

  if (!sendsMail) {
    return (
      <AuthCard
        title="Reset password"
        description="This server sends no mail. Whoever runs it can make a link for you to choose a new password."
        footer={footer}
      />
    )
  }
  if (sentTo) {
    return (
      <MailSent
        description={
          <>
            If <Address>{sentTo}</Address> has an account, a mail with a link to
            choose a new password is on its way.
          </>
        }
        footer={footer}
        onResend={() => requestMail(sentTo)}
      />
    )
  }
  return (
    <AuthCard
      title="Reset password"
      description="We mail you a link to choose a new one."
      footer={footer}
    >
      <form {...formProps(form)}>
        <form.AppForm>
          <form.AppField name="email">
            {(field) => (
              <field.TextField
                label="Email"
                type="email"
                autoComplete="username"
                autoFocus
              />
            )}
          </form.AppField>
          <form.FormProblem />
          <form.SubmitButton className="w-full">
            Send the link
          </form.SubmitButton>
        </form.AppForm>
      </form>
    </AuthCard>
  )
}
