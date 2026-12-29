import { PRODUCT_NAME } from "@agentbag/contract"
import { useQuery } from "@tanstack/react-query"
import { createFileRoute, useRouter } from "@tanstack/react-router"
import { Button } from "@workspace/ui/components/button"
import { Skeleton } from "@workspace/ui/components/skeleton"
import { type ReactNode, useEffect, useState } from "react"
import { z } from "zod"
import { AuthCard, AuthPage } from "@/components/auth/auth-page"
import {
  ConfirmIdentityProvider,
  useConfirmIdentity,
} from "@/components/auth/confirm-identity"
import { ButtonLink } from "@/components/button-link"
import { formProps, ProgressButton, useAppForm } from "@/components/form"
import { formatDateTime, formatSystem } from "@/lib/format"
import { requireSession } from "@/lib/guards"
import { pageHead } from "@/lib/page-title"
import { deviceQuery } from "@/lib/queries"
import { NO_INDEX } from "@/lib/robots"
import {
  approveDevice,
  denyDevice,
  type describeDevice,
} from "@/server/functions/device"

export const Route = createFileRoute("/device")({
  validateSearch: (search): { code?: string } =>
    search.code ? { code: String(search.code).slice(0, 20) } : {},
  beforeLoad: requireSession,
  head: () => {
    const { meta } = pageHead("Connect a machine")()
    return { meta: [...meta, NO_INDEX] }
  },
  component: Device,
})

function Device() {
  const { user } = Route.useRouteContext().session
  const { code } = Route.useSearch()
  return (
    <ConfirmIdentityProvider user={user}>
      <AuthPage>
        {code ? (
          <Decision key={code} code={code} email={user.email} />
        ) : (
          <EnterCode />
        )}
      </AuthPage>
    </ConfirmIdentityProvider>
  )
}

const LETTERS_ONLY = /[^A-Za-z]/g

function EnterCode() {
  const navigate = Route.useNavigate()
  const form = useAppForm({
    defaultValues: { code: "" },
    validators: {
      onSubmit: z.object({
        code: z
          .string()
          .refine(
            (typed) => typed.replace(LETTERS_ONLY, "").length === 8,
            "Enter the 8 letters your terminal shows."
          ),
      }),
    },
    canSubmitWhenInvalid: true,
    onSubmit: ({ value }) => {
      const letters = value.code.replace(LETTERS_ONLY, "").toUpperCase()
      const code = `${letters.slice(0, 4)}-${letters.slice(4)}`
      return navigate({ search: { code } })
    },
  })
  return (
    <AuthCard
      title="Connect a machine"
      description="Enter the code that your terminal shows."
    >
      <form {...formProps(form)}>
        <form.AppForm>
          <form.AppField name="code">
            {(field) => (
              <field.TextField
                label="Code"
                placeholder="XXXX-XXXX"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                className="font-mono uppercase placeholder:normal-case"
                autoFocus
              />
            )}
          </form.AppField>
          <form.SubmitButton className="w-full">Continue</form.SubmitButton>
        </form.AppForm>
      </form>
    </AuthCard>
  )
}

type Outcome = "approved" | "denied" | "expired" | "unknown" | "rate_limited"

const OUTCOMES: Record<Outcome, { title: string; description: string }> = {
  approved: {
    title: "Machine connected",
    description: "Go back to your terminal. You can close this page.",
  },
  denied: {
    title: "Request refused",
    description:
      "The machine got no access. If you did not start this, change your password.",
  },
  expired: {
    title: "This code has expired",
    description:
      "A code works for 10 minutes and once. Start again in your terminal.",
  },
  unknown: {
    title: "This code does not work",
    description:
      "It is mistyped, was used before, or is older than 10 minutes. Check your terminal.",
  },
  rate_limited: {
    title: "Too many wrong codes",
    description: "Wait 10 minutes, then try again.",
  },
}

function Decision({ code, email }: { code: string; email: string }) {
  const { data, error, refetch, isFetching } = useQuery(deviceQuery(code))
  const router = useRouter()
  const [outcome, setOutcome] = useState<Outcome | null>(null)

  const expiresInMs = data?.status === "waiting" ? data.expiresInMs : null
  useEffect(() => {
    if (expiresInMs === null || outcome) return
    const timer = setTimeout(() => setOutcome("expired"), expiresInMs)
    return () => clearTimeout(timer)
  }, [expiresInMs, outcome])

  if (outcome) return <End outcome={outcome} />
  if (data?.status === "unknown" || data?.status === "rate_limited") {
    return <End outcome={data.status} />
  }
  if (data?.status === "waiting") {
    return (
      <Request
        code={code}
        email={email}
        machine={data.machine}
        onDecided={setOutcome}
      />
    )
  }
  if (error || data) {
    return (
      <AuthCard
        title="The machine did not load"
        description="Your code is fine. Check your connection and try again."
      >
        <ProgressButton
          type="button"
          busy={isFetching}
          onClick={async () => {
            // Leads to the sign-in page when the session is what ended.
            await router.invalidate()
            void refetch()
          }}
        >
          Try again
        </ProgressButton>
      </AuthCard>
    )
  }
  return (
    <AuthCard
      title="Connect this machine?"
      description={<ReadThis email={email} />}
    >
      <Facts
        facts={["Machine", "System", "Address", "Asked"].map((name) => [
          name,
          <Skeleton key={name} className="h-5 w-32" />,
        ])}
      />
      <div className="grid grid-cols-2 gap-2">
        <Button type="button" variant="outline" disabled>
          Refuse
        </Button>
        <Button type="button" disabled>
          Connect
        </Button>
      </div>
    </AuthCard>
  )
}

function ReadThis({ email }: { email: string }) {
  return (
    <>
      It will read and change the bag of{" "}
      <span className="wrap-anywhere font-medium text-foreground">{email}</span>
      . Connect it only if you just ran {PRODUCT_NAME} on it.
    </>
  )
}

function Facts({ facts }: { facts: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
      {facts.map(([name, value]) => (
        <div key={name} className="col-span-2 grid grid-cols-subgrid">
          <dt className="text-muted-foreground">{name}</dt>
          <dd className="min-w-0 break-words font-medium">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

type Machine = Extract<
  Awaited<ReturnType<typeof describeDevice>>,
  { status: "waiting" }
>["machine"]

function Request({
  code,
  email,
  machine,
  onDecided,
}: {
  code: string
  email: string
  machine: Machine
  onDecided: (outcome: Outcome) => void
}) {
  const confirmIdentity = useConfirmIdentity()
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null)
  const [failed, setFailed] = useState(false)

  const decide = async (what: "approve" | "deny") => {
    const send = what === "approve" ? approveDevice : denyDevice
    setBusy(what)
    setFailed(false)
    try {
      let { status } = await send({ data: { userCode: code } })
      if (status === "sign_in_required" && (await confirmIdentity())) {
        status = (await send({ data: { userCode: code } })).status
      }
      if (status !== "sign_in_required") return onDecided(status)
    } catch {
      setFailed(true)
    }
    setBusy(null)
  }

  return (
    <AuthCard
      title="Connect this machine?"
      description={<ReadThis email={email} />}
    >
      <Facts
        facts={[
          ["Machine", machine.name],
          ["System", formatSystem(machine.os)],
          ["Address", machine.ipAddress ?? "Unknown"],
          ["Asked", formatDateTime(machine.createdAt)],
        ]}
      />
      {failed && (
        <p role="alert" className="text-destructive text-sm">
          That did not go through. Try again.
        </p>
      )}
      <div className="grid grid-cols-2 gap-2">
        <ProgressButton
          type="button"
          variant="outline"
          busy={busy === "deny"}
          disabled={busy !== null}
          onClick={() => decide("deny")}
        >
          Refuse
        </ProgressButton>
        <ProgressButton
          type="button"
          busy={busy === "approve"}
          disabled={busy !== null}
          onClick={() => decide("approve")}
        >
          Connect
        </ProgressButton>
      </div>
    </AuthCard>
  )
}

function End({ outcome }: { outcome: Outcome }) {
  const failed = outcome !== "approved" && outcome !== "denied"
  return (
    <div role="status">
      <AuthCard {...OUTCOMES[outcome]}>
        {failed ? (
          <ButtonLink to="/device">Enter another code</ButtonLink>
        ) : (
          <ButtonLink variant="outline" to="/bag">
            Go to your bag
          </ButtonLink>
        )}
      </AuthCard>
    </div>
  )
}
