import { PRODUCT_NAME } from "@agentbag/contract"
import { useQueryClient } from "@tanstack/react-query"
import { useRouter } from "@tanstack/react-router"
import { Button } from "@workspace/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog"
import { DownloadIcon } from "lucide-react"
import { QRCodeSVG } from "qrcode.react"
import { useState } from "react"
import { toast } from "sonner"
import { z } from "zod"
import { CopyButton } from "@/components/copy-button"
import {
  formProps,
  showCodeProblem,
  showProblem,
  useAppForm,
} from "@/components/form"
import { Badge } from "@/components/reui/badge"
import { FramePanel } from "@/components/reui/frame"
import { WhileOpen } from "@/components/while-open"
import { authClient } from "@/lib/auth-client"
import { ask, type Problem } from "@/lib/problem"
import { AuthenticatorCode, CurrentPassword } from "@/lib/schemas"
import { Section } from "./section"

type Setup = { totpURI: string; backupCodes: string[] }

export function TwoStepSection({
  email,
  enabled,
}: {
  email: string
  enabled: boolean
}) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const [open, setOpen] = useState<"on" | "off" | "codes" | null>(null)
  const [setup, setSetup] = useState<Setup | null>(null)
  const [newCodes, setNewCodes] = useState<string[] | null>(null)
  const [confirmed, setConfirmed] = useState(false)

  const close = () => {
    setOpen(null)
    setSetup(null)
    setNewCodes(null)
    setConfirmed(false)
  }
  const showsCodes = confirmed || newCodes !== null
  const refresh = async () => {
    await router.invalidate({ sync: true })
    void queryClient.invalidateQueries({ queryKey: ["sessions"] })
  }

  return (
    <Section
      title={
        <>
          <h2>Two-step login</h2>
          <Badge variant={enabled ? "success-light" : "outline"}>
            {enabled ? "On" : "Off"}
          </Badge>
        </>
      }
      description="A code from your phone after the password."
      action={
        <Button
          type="button"
          variant="outline"
          onClick={() => setOpen(enabled ? "off" : "on")}
        >
          {enabled ? "Turn off" : "Turn on"}
        </Button>
      }
    >
      <FramePanel className="text-muted-foreground text-sm">
        {enabled
          ? "Signing in with your password also needs a code from your app, or a backup code. A passkey needs neither."
          : "Works with any authenticator app, such as 1Password, Google Authenticator or Microsoft Authenticator."}
      </FramePanel>
      {enabled && (
        <FramePanel className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <p className="min-w-0 text-muted-foreground text-sm">
            Lost your backup codes, or used most of them?
          </p>
          <Button
            type="button"
            variant="outline"
            onClick={() => setOpen("codes")}
          >
            Make new backup codes
          </Button>
        </FramePanel>
      )}
      <Dialog
        open={open !== null}
        // The backup codes are shown once: only their own button closes them.
        onOpenChange={(next) => !next && !showsCodes && close()}
      >
        <DialogContent showCloseButton={!showsCodes}>
          <WhileOpen open={open !== null}>
            {open === "off" && (
              <TurnOff
                email={email}
                onDone={async () => {
                  await refresh()
                  close()
                  toast.success("Two-step login is off")
                }}
              />
            )}
            {open === "on" && !setup && (
              <StartSetup email={email} onStarted={setSetup} />
            )}
            {open === "on" && setup && !confirmed && (
              <ConfirmApp
                totpURI={setup.totpURI}
                onConfirmed={async () => {
                  setConfirmed(true)
                  await refresh()
                }}
              />
            )}
            {open === "on" && setup && confirmed && (
              <BackupCodes
                title="Two-step login is on"
                codes={setup.backupCodes}
                onDone={close}
              />
            )}
            {open === "codes" && !newCodes && (
              <ReplaceCodes
                email={email}
                onReplaced={(codes) => {
                  setNewCodes(codes)
                  void refresh()
                }}
              />
            )}
            {open === "codes" && newCodes && (
              <BackupCodes
                title="Your new backup codes"
                codes={newCodes}
                onDone={close}
              />
            )}
          </WhileOpen>
        </DialogContent>
      </Dialog>
    </Section>
  )
}

function StartSetup({
  email,
  onStarted,
}: {
  email: string
  onStarted: (setup: Setup) => void
}) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>Turn on two-step login</DialogTitle>
        <DialogDescription>Enter your password to start.</DialogDescription>
      </DialogHeader>
      <PasswordForm
        email={email}
        submitLabel="Continue"
        onSubmit={async (password) => {
          const { data, problem } = await ask(
            authClient.twoFactor.enable({ password })
          )
          if (problem) return problem
          if ("totpURI" in data) onStarted(data as Setup)
          return null
        }}
      />
    </>
  )
}

function TurnOff({
  email,
  onDone,
}: {
  email: string
  onDone: () => Promise<void>
}) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>Turn off two-step login?</DialogTitle>
        <DialogDescription>
          Your password alone will then sign you in. The backup codes stop
          working.
        </DialogDescription>
      </DialogHeader>
      <PasswordForm
        email={email}
        submitLabel="Turn off"
        destructive
        onSubmit={async (password) => {
          const { problem } = await ask(
            authClient.twoFactor.disable({ password })
          )
          if (!problem) await onDone()
          return problem
        }}
      />
    </>
  )
}

function ReplaceCodes({
  email,
  onReplaced,
}: {
  email: string
  onReplaced: (codes: string[]) => void
}) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>Make new backup codes?</DialogTitle>
        <DialogDescription>
          The old ones stop working at once. Enter your password to go on.
        </DialogDescription>
      </DialogHeader>
      <PasswordForm
        email={email}
        submitLabel="Make new codes"
        onSubmit={async (password) => {
          const { data, problem } = await ask(
            authClient.twoFactor.generateBackupCodes({ password })
          )
          if (problem) return problem
          onReplaced(data.backupCodes)
          return null
        }}
      />
    </>
  )
}

function PasswordForm({
  email,
  submitLabel,
  destructive = false,
  onSubmit,
}: {
  email: string
  submitLabel: string
  destructive?: boolean
  onSubmit: (password: string) => Promise<Problem | null>
}) {
  const form = useAppForm({
    defaultValues: { password: "" },
    validators: { onSubmit: z.object({ password: CurrentPassword }) },
    canSubmitWhenInvalid: true,
    onSubmit: async ({ value, formApi }) => {
      const problem = await onSubmit(value.password)
      if (!problem) return
      const field = problem.code === "INVALID_PASSWORD" ? "password" : undefined
      showProblem(formApi, { ...problem, field })
    },
  })
  return (
    <form {...formProps(form)}>
      <form.AppForm>
        <input
          type="email"
          name="email"
          autoComplete="username"
          value={email}
          readOnly
          hidden
        />
        <form.AppField name="password">
          {(field) => (
            <field.PasswordField
              label="Password"
              autoComplete="current-password"
              autoFocus
            />
          )}
        </form.AppField>
        <form.FormProblem />
        <form.SubmitButton variant={destructive ? "destructive" : "default"}>
          {submitLabel}
        </form.SubmitButton>
      </form.AppForm>
    </form>
  )
}

function ConfirmApp({
  totpURI,
  onConfirmed,
}: {
  totpURI: string
  onConfirmed: () => Promise<void>
}) {
  const key = new URL(totpURI).searchParams.get("secret") ?? ""
  const form = useAppForm({
    defaultValues: { code: "" },
    validators: { onSubmit: z.object({ code: AuthenticatorCode }) },
    canSubmitWhenInvalid: true,
    onSubmit: async ({ value, formApi }) => {
      const { problem } = await ask(authClient.twoFactor.verifyTotp(value))
      if (problem?.code === "INVALID_CODE") {
        return showCodeProblem(formApi, { ...problem, field: "code" })
      }
      if (problem) return showProblem(formApi, problem)
      await onConfirmed()
    },
  })
  return (
    <>
      <DialogHeader>
        <DialogTitle>Add it to your app</DialogTitle>
        <DialogDescription>
          Scan this with your authenticator app, then enter the code it shows.
        </DialogDescription>
      </DialogHeader>
      {/* Scanners need dark on light, in the dark theme too. */}
      <QRCodeSVG
        value={totpURI}
        size={184}
        marginSize={4}
        bgColor="#ffffff"
        fgColor="#0a0a0a"
        title="QR code for your authenticator app"
        className="mx-auto"
      />
      <div className="flex flex-col gap-1">
        <p className="text-muted-foreground text-xs">
          Cannot scan? Enter this key in the app.
        </p>
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 break-words font-mono text-xs">
            {key.match(/.{1,4}/g)?.join(" ")}
          </code>
          <CopyButton text={key} label="Copy the key" />
        </div>
      </div>
      <form {...formProps(form)}>
        <form.AppForm>
          <form.AppField name="code">
            {(field) => <field.CodeField label="Code from the app" />}
          </form.AppField>
          <form.FormProblem />
          <form.SubmitButton>Turn on</form.SubmitButton>
        </form.AppForm>
      </form>
    </>
  )
}

function BackupCodes({
  title,
  codes,
  onDone,
}: {
  title: string
  codes: string[]
  onDone: () => void
}) {
  const text = codes.join("\n")
  const download = () => {
    const url = URL.createObjectURL(new Blob([`${text}\n`]))
    const link = document.createElement("a")
    link.href = url
    link.download = `${PRODUCT_NAME.toLowerCase()}-backup-codes.txt`
    link.click()
    URL.revokeObjectURL(url)
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          Save these backup codes. Each one signs you in once when you do not
          have your phone. You will not see them again.
        </DialogDescription>
      </DialogHeader>
      <ul
        aria-label="Backup codes"
        className="grid grid-cols-2 gap-x-4 gap-y-2 text-center font-mono text-sm"
      >
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="grid grid-cols-2 gap-2">
        <CopyButton text={text} label="Copy the codes">
          Copy
        </CopyButton>
        <Button type="button" variant="outline" onClick={download}>
          <DownloadIcon data-icon="inline-start" />
          Download
        </Button>
      </div>
      <Button type="button" onClick={onDone}>
        I saved them
      </Button>
    </>
  )
}
