import { createFileRoute } from "@tanstack/react-router"
import { useState } from "react"
import { AuthCard } from "@/components/auth/auth-page"
import { NewPasswordForm } from "@/components/auth/new-password-form"
import { ButtonLink } from "@/components/button-link"
import { pageHead } from "@/lib/page-title"
import { accountRules } from "@/server/functions/account"

export const Route = createFileRoute("/_auth/reset-password")({
  validateSearch: (search): { token?: string } =>
    search.token ? { token: String(search.token) } : {},
  loader: () => accountRules(),
  head: pageHead("Choose a new password"),
  component: ResetPassword,
})

function ResetPassword() {
  const { token } = Route.useSearch()
  const { minPasswordLength, sendsMail } = Route.useLoaderData()
  const [state, setState] = useState<"open" | "over" | "done">("open")

  if (state === "done") {
    return (
      <AuthCard
        title="Password changed"
        description="You were signed out everywhere. Your passkeys were removed; add them again in Security."
      >
        <ButtonLink to="/sign-in">Sign in</ButtonLink>
      </AuthCard>
    )
  }
  if ((!token || state === "over") && !sendsMail) {
    return (
      <AuthCard
        title="This link no longer works"
        description="It is too old, or it was used before. Whoever runs this server can make a new one."
      />
    )
  }
  if (!token || state === "over") {
    return (
      <AuthCard
        title="This link no longer works"
        description="It is older than one hour, or it was used before."
      >
        <ButtonLink to="/forgot-password">Get a new link</ButtonLink>
      </AuthCard>
    )
  }
  return (
    <AuthCard
      title="Choose a new password"
      description="This signs you out on every browser and removes your passkeys."
    >
      <NewPasswordForm
        token={token}
        minLength={minPasswordLength}
        submitLabel="Change password"
        onLinkOver={() => setState("over")}
        onDone={() => setState("done")}
      />
    </AuthCard>
  )
}
