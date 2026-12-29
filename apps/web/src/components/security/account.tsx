import { MailIcon } from "lucide-react"
import { Row, Section } from "./section"

export function AccountSection({ email }: { email: string }) {
  return (
    <Section
      title={<h2>Account</h2>}
      description="The email address you sign in with."
    >
      <Row
        icon={<MailIcon />}
        title={<span className="min-w-0 break-all">{email}</span>}
        meta="Links to reset your password go here."
      />
    </Section>
  )
}
