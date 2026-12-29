import { useQueryClient } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { CircleCheckIcon } from "lucide-react"
import { useState } from "react"
import { AuthCard } from "@/components/auth/auth-page"
import { SignInForm, type SignInStep } from "@/components/auth/sign-in-form"
import { Alert, AlertDescription } from "@/components/reui/alert"
import { TextLink } from "@/components/text-link"
import { requireGuest } from "@/lib/guards"
import { pageHead } from "@/lib/page-title"
import { redirectSearch, returnPath } from "@/lib/return-path"

type Search = { redirect?: string; notice?: "password-set" }

export const Route = createFileRoute("/_auth/sign-in")({
  validateSearch: (search): Search => ({
    ...redirectSearch(search),
    ...(search.notice === "password-set" && { notice: search.notice }),
  }),
  beforeLoad: requireGuest,
  head: pageHead("Sign in"),
  component: SignIn,
})

function SignIn() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const queryClient = useQueryClient()
  const [step, setStep] = useState<SignInStep>("password")
  const { redirect } = search

  return (
    <AuthCard
      title={step === "password" ? "Sign in" : "Two-step login"}
      description={
        step === "code" ? "One more step for your account." : undefined
      }
      footer={
        step === "password" && (
          <>
            No account yet?
            <TextLink to="/sign-up" search={{ redirect }}>
              Sign up
            </TextLink>
          </>
        )
      }
    >
      {search.notice === "password-set" && step === "password" && (
        <Alert variant="success" role="status">
          <CircleCheckIcon />
          <AlertDescription className="text-foreground">
            Your password is set. Sign in with it.
          </AlertDescription>
        </Alert>
      )}
      <SignInForm
        step={step}
        onStep={setStep}
        onSignedIn={() => {
          // It may hold what an account before this one has read.
          queryClient.clear()
          return navigate({ href: returnPath(redirect), replace: true })
        }}
      />
    </AuthCard>
  )
}
