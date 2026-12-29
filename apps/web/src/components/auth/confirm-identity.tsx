import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useRouter } from "@tanstack/react-router"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog"
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useRef,
  useState,
} from "react"
import { authClient } from "@/lib/auth-client"
import { ask } from "@/lib/problem"
import { passkeysQuery, readBeforeOpening } from "@/lib/queries"
import { useSessionWatch } from "./session-watch"
import { SignInForm, type SignInStep } from "./sign-in-form"

/** `reason` tells why, when it is not that the sign-in is old. */
type Confirm = (reason?: string) => Promise<boolean>

const ConfirmContext = createContext<Confirm | null>(null)

/**
 * Asks the signed-in person for their password or passkey again, on top of what
 * they are doing. Resolves to `false` when they close the window instead.
 */
export function useConfirmIdentity() {
  const confirm = useContext(ConfirmContext)
  if (!confirm) throw new Error("ConfirmIdentityProvider is missing")
  return confirm
}

export function ConfirmIdentityProvider({
  user,
  children,
}: {
  user: { id: string; email: string }
  children: ReactNode
}) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState<string>()
  const answer = useRef<(confirmed: boolean) => void>(undefined)
  useSessionWatch(user.id, open)

  const confirm = useCallback<Confirm>(
    async (why) => {
      // Before the window opens, which would grow by the button for a passkey.
      await readBeforeOpening(queryClient, passkeysQuery)
      setReason(why)
      setOpen(true)
      return new Promise((resolve) => {
        answer.current = resolve
      })
    },
    [queryClient]
  )
  const finish = (confirmed: boolean) => {
    setOpen(false)
    answer.current?.(confirmed)
  }

  return (
    <ConfirmContext value={confirm}>
      {children}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (next) return
          finish(false)
          // Halfway through two-step login the old sign-in is already gone.
          void router.invalidate()
        }}
      >
        <DialogContent>
          <ConfirmIdentity
            user={user}
            reason={reason}
            onConfirmed={() => finish(true)}
          />
        </DialogContent>
      </Dialog>
    </ConfirmContext>
  )
}

function ConfirmIdentity({
  user,
  reason = "You signed in a while ago. Enter your password to go on.",
  onConfirmed,
}: {
  user: { id: string; email: string }
  reason?: string
  onConfirmed: () => void
}) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const [step, setStep] = useState<SignInStep>("password")
  // The new sign-in takes the place of this one.
  const { data: replaced } = useQuery({
    queryKey: ["replaced-session"],
    queryFn: async () => {
      const { data } = await ask(authClient.getSession())
      return data?.session.token ?? null
    },
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  })
  const passkeys = useQuery(passkeysQuery)

  const signedIn = async (userId: string) => {
    if (userId !== user.id) {
      // A passkey of another account was picked: show that account instead.
      window.location.reload()
      return
    }
    if (replaced) await ask(authClient.revokeSession({ token: replaced }))
    await router.invalidate({ sync: true })
    void queryClient.invalidateQueries({ queryKey: ["sessions"] })
    onConfirmed()
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {step === "password" ? "Confirm it's you" : "Two-step login"}
        </DialogTitle>
        <DialogDescription>
          {step === "password" ? reason : "One more step for your account."}
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-5">
        <SignInForm
          step={step}
          onStep={setStep}
          onSignedIn={signedIn}
          knownEmail={user.email}
          offerPasskey={Boolean(passkeys.data?.length)}
        />
      </div>
    </>
  )
}
