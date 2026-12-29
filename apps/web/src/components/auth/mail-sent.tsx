import { type ReactNode, useEffect, useState } from "react"
import { ProgressButton } from "@/components/form"
import type { Problem } from "@/lib/problem"
import { AuthCard } from "./auth-page"

/** The server takes three requests a minute, so the button rests a while. */
const REST_SECONDS = 30

/** "Check your email", in words that never tell whether an account exists. */
export function MailSent({
  description,
  onResend,
  footer,
  children,
}: {
  description: ReactNode
  onResend: () => Promise<Problem | null>
  footer: ReactNode
  children?: ReactNode
}) {
  const [rest, setRest] = useState(REST_SECONDS)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<ReactNode>(null)

  useEffect(() => {
    if (rest === 0) return
    const timer = setTimeout(() => setRest(rest - 1), 1000)
    return () => clearTimeout(timer)
  }, [rest])

  const resend = async () => {
    setBusy(true)
    const problem = await onResend()
    setBusy(false)
    if (problem) {
      setStatus(<span className="text-destructive">{problem.message}</span>)
    } else {
      setStatus("Sent again.")
      setRest(REST_SECONDS)
    }
  }

  return (
    <AuthCard
      title="Check your email"
      description={<>{description} The link works for one hour.</>}
      footer={footer}
    >
      <p className="text-muted-foreground">
        Nothing there? Look in the spam folder, or send it again. We send at
        most three mails an hour.
      </p>
      <ProgressButton
        type="button"
        variant="outline"
        className="w-full tabular-nums"
        busy={busy}
        disabled={rest > 0}
        onClick={resend}
      >
        {rest > 0 ? `Send again in ${rest} s` : "Send again"}
      </ProgressButton>
      {children}
      <p role="status" className="min-h-5 text-center">
        {status}
      </p>
    </AuthCard>
  )
}

export function Address({ children }: { children: string }) {
  return (
    <span className="wrap-anywhere font-medium text-foreground">
      {children}
    </span>
  )
}
