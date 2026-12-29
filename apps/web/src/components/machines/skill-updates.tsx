import { useQuery } from "@tanstack/react-query"
import { Skeleton } from "@workspace/ui/components/skeleton"
import { FramePanel } from "@/components/reui/frame"
import { RowsProblem, Section } from "@/components/security/section"
import { TextLink } from "@/components/text-link"
import { BILLING_PATH } from "@/lib/billing-path"
import {
  skillUpdatesQuery,
  useSentSkillUpdates,
  useSwitchSkillUpdates,
} from "@/lib/machine-queries"
import { SwitchCard } from "./switch-card"

/** One setting for the account, for all its machines. */
export function SkillUpdates() {
  const { data, error, refetch } = useQuery(skillUpdatesQuery)
  const switchTo = useSwitchSkillUpdates()
  const sent = useSentSkillUpdates().at(-1)
  return (
    <Section
      title={<h2>Skill updates after sessions</h2>}
      description="Your own agent improves the skills of yours that a session used."
    >
      {error && !data && (
        <RowsProblem
          message="This setting did not load."
          action="Try again"
          onAction={() => refetch()}
        />
      )}
      {!error && !data && (
        <FramePanel role="status" aria-label="Loading">
          <Skeleton className="h-15 w-full" />
        </FramePanel>
      )}
      {data && (
        <FramePanel className="flex flex-col gap-3">
          <SwitchCard
            title="Improve my skills after a session"
            label="Skill updates after sessions"
            checked={sent ?? data.settings.enabled}
            // On Free it can only be switched off.
            disabled={!data.isOnPlan && !data.settings.enabled}
            onChange={switchTo}
          >
            One setting for all your machines. At most {data.settings.dailyCap}{" "}
            runs a day on each.
          </SwitchCard>
          <p className="text-muted-foreground text-sm">
            It runs on your machine when your next session starts, never on our
            server. Codex and Copilot CLI use your own login there. Claude Code
            runs only with an API key, not on a plan login. Each update is a
            version in{" "}
            <TextLink to="/bag" search={{ view: "history" }}>
              your bag's history
            </TextLink>
            , with its changes shown, and you can undo it.
          </p>
          {!data.isOnPlan && (
            <p className="text-muted-foreground text-sm">
              {data.settings.enabled
                ? "It does not run now, because it is part of "
                : "It is part of "}
              <TextLink to={BILLING_PATH}>Pro</TextLink>.
            </p>
          )}
        </FramePanel>
      )}
    </Section>
  )
}
