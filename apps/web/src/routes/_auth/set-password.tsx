import { createFileRoute } from "@tanstack/react-router"
import { useState } from "react"
import { AuthCard } from "@/components/auth/auth-page"
import { NewPasswordForm } from "@/components/auth/new-password-form"
import { ButtonLink } from "@/components/button-link"
import { pageHead } from "@/lib/page-title"
import { takeReturnPath } from "@/lib/return-path"
import { accountRules } from "@/server/functions/account"

export const Route = createFileRoute("/_auth/set-password")({
  validateSearch: (search): { token?: string } =>
    search.token ? { token: String(search.token) } : {},
  loader: () => accountRules(),
  head: pageHead("Set your password"),
  component: SetPassword,
})

function SetPassword() {
  const { token } = Route.useSearch()
  const { minPasswordLength, sendsMail } = Route.useLoaderData()
  const navigate = Route.useNavigate()
  const [linkOver, setLinkOver] = useState(false)

  if ((!token || linkOver) && !sendsMail) {
    return (
      <AuthCard
        title="This link no longer works"
        description="It is too old, or it was used before. Whoever runs this server can make a new one."
      />
    )
  }
  if (!token || linkOver) {
    return (
      <AuthCard
        title="This link no longer works"
        description="It is older than one hour, or it was used before. Enter your address again to get a new one."
      >
        <ButtonLink to="/sign-up">Get a new link</ButtonLink>
      </AuthCard>
    )
  }
  return (
    <AuthCard
      title="Set your password"
      description="This also confirms your email address."
    >
      <NewPasswordForm
        token={token}
        minLength={minPasswordLength}
        submitLabel="Set password"
        onLinkOver={() => setLinkOver(true)}
        onDone={() =>
          navigate({
            to: "/sign-in",
            search: { notice: "password-set", ...takeReturnPath() },
            replace: true,
          })
        }
      />
    </AuthCard>
  )
}
