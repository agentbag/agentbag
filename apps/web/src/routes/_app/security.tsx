import { createFileRoute, getRouteApi } from "@tanstack/react-router"
import { AccountSection } from "@/components/security/account"
import { ActivitySection } from "@/components/security/activity"
import { DeleteAccountSection } from "@/components/security/delete-account"
import { PasskeysSection } from "@/components/security/passkeys"
import { PasswordSection } from "@/components/security/password"
import { SessionsSection } from "@/components/security/sessions"
import { TwoStepSection } from "@/components/security/two-step"
import { PageHeader } from "@/components/shell/app-shell"
import { pageHead } from "@/lib/page-title"
import { passkeysQuery, readAhead, sessionsQuery } from "@/lib/queries"
import { accountRules } from "@/server/functions/account"

export const Route = createFileRoute("/_app/security")({
  loader: ({ context }) => {
    readAhead(context.queryClient, passkeysQuery)
    readAhead(context.queryClient, sessionsQuery)
    return accountRules()
  },
  staleTime: Number.POSITIVE_INFINITY,
  head: pageHead("Security"),
  component: Security,
})

function Security() {
  const { user, sessionId } = getRouteApi("/_app").useLoaderData().session
  const { minPasswordLength } = Route.useLoaderData()
  return (
    <>
      <PageHeader
        title="Security"
        description="How you sign in, and where you are signed in."
      />
      <AccountSection email={user.email} />
      <PasswordSection email={user.email} minLength={minPasswordLength} />
      <PasskeysSection />
      <TwoStepSection email={user.email} enabled={user.twoFactorEnabled} />
      <SessionsSection sessionId={sessionId} />
      <ActivitySection />
      <DeleteAccountSection email={user.email} />
    </>
  )
}
