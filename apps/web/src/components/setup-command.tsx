import { CLI_NAME } from "@agentbag/contract"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@workspace/ui/components/empty"
import {
  InputGroup,
  InputGroupAddon,
} from "@workspace/ui/components/input-group"
import { LaptopIcon } from "lucide-react"
import { CopyButton } from "@/components/copy-button"
import { Frame, FramePanel } from "@/components/reui/frame"
import { useServer } from "@/lib/server-info"
import type { ServerInfo } from "@/server/functions/server-info"

/** `slug` names a bag that setup does not take by itself. */
function setupCommand(slug: string | undefined, server: ServerInfo) {
  return [
    `npx ${CLI_NAME} setup`,
    // The tool goes to agentbag.dev by itself, and remembers another address.
    ...(server.selfHosted ? [`--server ${server.address}`] : []),
    ...(slug ? [`--bag ${slug}`] : []),
  ].join(" ")
}

/** The command that puts a machine on the account, ready to copy. */
export function SetupCommand({ slug }: { slug?: string }) {
  const command = setupCommand(slug, useServer())
  return (
    // Not a field: a long command wraps, and nothing of it is out of sight.
    <InputGroup aria-label="Setup command" className="h-auto min-h-8">
      <code className="wrap-anywhere min-w-0 flex-1 select-all py-1.5 ps-2.5 text-start font-mono text-base md:text-sm">
        {command}
      </code>
      <InputGroupAddon align="inline-end">
        <CopyButton
          text={command}
          label="Copy the command"
          variant="ghost"
          size="icon-xs"
        />
      </InputGroupAddon>
    </InputGroup>
  )
}

/** A screen that has nothing to show before the first machine is set up. */
export function NoMachine({
  title,
  description,
  slug,
}: {
  title: string
  description: string
  slug?: string
}) {
  return (
    <Frame>
      <FramePanel>
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <LaptopIcon />
            </EmptyMedia>
            <EmptyTitle>
              <h2>{title}</h2>
            </EmptyTitle>
            <EmptyDescription>{description}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <SetupCommand slug={slug} />
          </EmptyContent>
        </Empty>
      </FramePanel>
    </Frame>
  )
}
