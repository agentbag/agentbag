import { useQuery } from "@tanstack/react-query"
import {
  KeyRoundIcon,
  LaptopIcon,
  LockIcon,
  LogInIcon,
  type LucideIcon,
  ShieldCheckIcon,
} from "lucide-react"
import { Facts, LoadProblem } from "@/components/bag/parts"
import { FramePanel } from "@/components/reui/frame"
import { formatDateTime } from "@/lib/format"
import { activityQuery } from "@/lib/queries"
import type { SecurityEvent } from "@/server/functions/account"
import { Row, RowSkeleton, Section } from "./section"

const KINDS: Record<SecurityEvent["kind"], { text: string; icon: LucideIcon }> =
  {
    signed_in: { text: "Signed in", icon: LogInIcon },
    passkey_added: { text: "Passkey added", icon: KeyRoundIcon },
    passkey_removed: { text: "Passkey removed", icon: KeyRoundIcon },
    password_changed: { text: "Password changed", icon: LockIcon },
    two_factor_enabled: { text: "Two-step login on", icon: ShieldCheckIcon },
    two_factor_disabled: { text: "Two-step login off", icon: ShieldCheckIcon },
    backup_codes_replaced: { text: "New backup codes", icon: ShieldCheckIcon },
    machine_added: { text: "Machine signed in", icon: LaptopIcon },
    machine_removed: { text: "Machine removed", icon: LaptopIcon },
  }

export function ActivitySection() {
  const { data, error, refetch } = useQuery(activityQuery)
  return (
    <Section
      title={<h2>Recent activity</h2>}
      description="If one of these was not you, change your password."
    >
      {error && !data && (
        <FramePanel>
          <LoadProblem error={error} what="The activity" onRetry={refetch} />
        </FramePanel>
      )}
      {!error && !data && (
        <>
          <RowSkeleton />
          <RowSkeleton />
          <RowSkeleton />
        </>
      )}
      {data?.length === 0 && (
        <FramePanel className="text-muted-foreground text-sm">
          Nothing yet.
        </FramePanel>
      )}
      {data?.map((event) => (
        <ActivityRow key={event.id} event={event} />
      ))}
    </Section>
  )
}

function ActivityRow({
  event: { kind, details, ipAddress, createdAt },
}: {
  event: SecurityEvent
}) {
  const { text, icon: Icon } = KINDS[kind]
  const { machine, method } = details
  return (
    <Row
      icon={<Icon />}
      title={text}
      meta={
        <Facts
          facts={[
            ...(machine
              ? [
                  {
                    key: "machine",
                    node: <span className="wrap-anywhere">{machine}</span>,
                  },
                ]
              : []),
            ...(method ? [{ key: "method", node: `With ${method}` }] : []),
            { key: "time", node: formatDateTime(createdAt) },
            ...(ipAddress
              ? [
                  {
                    key: "address",
                    node: <span className="break-all">{ipAddress}</span>,
                  },
                ]
              : []),
          ]}
        />
      }
    />
  )
}
