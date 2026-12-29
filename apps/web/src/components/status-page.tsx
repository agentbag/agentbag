import { type ErrorComponentProps, useRouter } from "@tanstack/react-router"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@workspace/ui/components/empty"
import { type ReactNode, useEffect, useState } from "react"
import { ButtonLink } from "@/components/button-link"
import { ProgressButton } from "./form"

function StatusPage({
  title,
  description,
  children,
}: {
  title: string
  description: string
  children: ReactNode
}) {
  return (
    <main className="flex min-h-[70svh] p-4">
      <Empty>
        <EmptyHeader>
          <EmptyTitle>
            <h1>{title}</h1>
          </EmptyTitle>
          <EmptyDescription>{description}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>{children}</EmptyContent>
      </Empty>
    </main>
  )
}

export function NotFoundPage() {
  return (
    <StatusPage
      title="Page not found"
      description="Nothing is at this address."
    >
      <ButtonLink to="/">Go to the start page</ButtonLink>
    </StatusPage>
  )
}

export function ErrorPage({ error }: ErrorComponentProps) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  useEffect(() => console.error(error), [error])
  return (
    <StatusPage
      title="This page did not load"
      description="Something went wrong on the way. Your data is safe."
    >
      <ProgressButton
        type="button"
        busy={busy}
        onClick={async () => {
          setBusy(true)
          await router.invalidate()
          setBusy(false)
        }}
      >
        Try again
      </ProgressButton>
    </StatusPage>
  )
}
