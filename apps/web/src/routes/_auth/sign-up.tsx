import { createFileRoute } from "@tanstack/react-router"
import { Button } from "@workspace/ui/components/button"
import { MailIcon } from "lucide-react"
import { useState } from "react"
import { z } from "zod"
import { AuthCard } from "@/components/auth/auth-page"
import { Address, MailSent } from "@/components/auth/mail-sent"
import { Turnstile } from "@/components/auth/turnstile"
import { formProps, showProblem, useAppForm } from "@/components/form"
import { TextLink } from "@/components/text-link"
import { requireGuest } from "@/lib/guards"
import { pageHead } from "@/lib/page-title"
import { isCaptchaProblem, type Problem } from "@/lib/problem"
import { redirectSearch, rememberReturnPath } from "@/lib/return-path"
import { Email } from "@/lib/schemas"
import { requestAccount } from "@/lib/sign-up"
import { accountRules } from "@/server/functions/account"

export const Route = createFileRoute("/_auth/sign-up")({
  validateSearch: (search): { redirect?: string } => redirectSearch(search),
  beforeLoad: requireGuest,
  loader: () => accountRules(),
  staleTime: Number.POSITIVE_INFINITY,
  head: pageHead("Sign up"),
  component: SignUp,
})

function SignUp() {
  const { signUpOpen, selfHosted } = Route.useLoaderData()
  const { redirect } = Route.useSearch()
  const [sentTo, setSentTo] = useState<string | null>(null)
  const captcha = useCaptcha()

  const request = async (email: string): Promise<Problem | null> => {
    if (captcha.problem) return captcha.problem
    const { problem } = await requestAccount(email, captcha.token)
    // A token works once, whatever the answer was.
    captcha.renew()
    if (!problem) {
      rememberReturnPath(redirect)
      return null
    }
    return isCaptchaProblem(problem)
      ? { message: "The check did not pass. Try again." }
      : problem
  }

  const footer = (
    <>
      Have an account?
      <TextLink to="/sign-in" search={{ redirect }}>
        Sign in
      </TextLink>
    </>
  )

  if (!signUpOpen) {
    return (
      <AuthCard
        title="Sign-up is closed"
        description={
          selfHosted
            ? "Whoever runs this server can make an account for you."
            : "New accounts cannot be opened at the moment. Existing accounts work as usual."
        }
        footer={footer}
      />
    )
  }
  if (sentTo) {
    return (
      <MailSent
        description={
          <>
            We sent a mail to <Address>{sentTo}</Address>. Open the link in it
            to go on.
          </>
        }
        footer={footer}
        onResend={() => request(sentTo)}
      >
        {captcha.widget}
        <Button type="button" variant="ghost" onClick={() => setSentTo(null)}>
          Use another address
        </Button>
      </MailSent>
    )
  }
  return (
    <AuthCard
      title="Sign up"
      description="We mail you a link to set your password."
      footer={footer}
    >
      <SignUpForm request={request} onSent={setSentTo}>
        {captcha.widget}
      </SignUpForm>
    </AuthCard>
  )
}

/** Cloudflare's check, when the server asks for one. */
function useCaptcha() {
  const { turnstileSiteKey } = Route.useLoaderData()
  const [round, setRound] = useState(0)
  const [token, setToken] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  let problem: Problem | null = null
  if (turnstileSiteKey && failed) {
    problem = { message: "The check did not load. Reload the page." }
  } else if (turnstileSiteKey && !token) {
    problem = { message: "Wait for the check to finish, then try again." }
  }
  return {
    token,
    problem,
    renew: () => {
      setToken(null)
      setRound((last) => last + 1)
    },
    widget: turnstileSiteKey && (
      <Turnstile
        key={round}
        siteKey={turnstileSiteKey}
        onToken={setToken}
        onFail={() => setFailed(true)}
      />
    ),
  }
}

function SignUpForm({
  request,
  onSent,
  children,
}: {
  request: (email: string) => Promise<Problem | null>
  onSent: (email: string) => void
  children: React.ReactNode
}) {
  const form = useAppForm({
    defaultValues: { email: "" },
    validators: { onSubmit: z.object({ email: Email }) },
    canSubmitWhenInvalid: true,
    onSubmit: async ({ value, formApi }) => {
      const problem = await request(value.email)
      if (problem) return showProblem(formApi, problem)
      onSent(value.email)
    },
  })
  return (
    <form {...formProps(form)}>
      <form.AppForm>
        <form.AppField name="email">
          {(field) => (
            <field.TextField
              label="Email"
              type="email"
              autoComplete="email"
              autoFocus
            />
          )}
        </form.AppField>
        {children}
        <form.FormProblem />
        <form.SubmitButton className="w-full">
          <MailIcon data-icon="inline-start" />
          Continue with email
        </form.SubmitButton>
      </form.AppForm>
    </form>
  )
}
