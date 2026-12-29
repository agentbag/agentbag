import {
  AGENT_NAMES,
  type Agent,
  isPluginAgent,
  PRODUCT_NAME,
  pluginCommands,
  sourceAddress,
} from "@agentbag/contract"
import { CopyButton } from "@/components/copy-button"
import { SwitchCard } from "@/components/machines/switch-card"
import { TextAnchor, TextLink } from "@/components/text-link"
import type { Item } from "@/server/services/bagContents"
import type { BagScreen } from "@/server/services/bagView"
import { listNames } from "./text"
import { useBagChange } from "./use-bag-change"

/**
 * What happens with a plugin on the machines. It is requested there and never
 * called installed: the agent downloads it, and nobody tells us that it did.
 */
export function PluginPanel({
  item: { id, title, plugin },
  screen: { bag, head },
}: {
  item: Item
  screen: BagScreen
}) {
  const { change, blocked } = useBagChange(bag.id, head?.seq ?? 0)
  if (!plugin) return null
  const { agents, enabled, source } = plugin
  const asked = agents.filter(isPluginAgent).map((agent) => AGENT_NAMES[agent])
  const byHand = agents.flatMap((agent) => {
    const commands = pluginCommands(plugin, agent)
    return commands.length > 0 ? [{ agent, command: commands.join("\n") }] : []
  })
  return (
    <div className="flex flex-col gap-3 text-muted-foreground text-sm">
      <SwitchCard
        title="Use this plugin"
        label={`Use ${title}`}
        checked={enabled}
        disabled={bag.readOnly || blocked}
        onChange={(on) => change({ do: "switch-plugin", path: id, on })}
      >
        {enabled
          ? "In the agents below, on the machines that sync plugins."
          : "It stays in the bag, and no agent is asked for it."}
      </SwitchCard>
      <p>
        A plugin is somebody else's program. This one comes from{" "}
        <TextAnchor
          href={sourceAddress(source)}
          target="_blank"
          rel="noopener noreferrer"
          className="break-all"
        >
          {sourceAddress(source).replace("https://", "")}
        </TextAnchor>
        .
      </p>
      {enabled && asked.length > 0 && (
        <p>
          Requested in {listNames(asked)}, on machines where plugins are{" "}
          <TextLink to="/machines">switched on</TextLink>. The agent downloads
          it at its next start, and {PRODUCT_NAME} cannot see whether it did.
        </p>
      )}
      {enabled &&
        byHand.map(({ agent, command }) => (
          <div key={agent} className="flex flex-col gap-1">
            <p>
              {AGENT_NAMES[agent as Agent]} takes it by a command. Run this on
              each machine:
            </p>
            <div className="flex items-start gap-2">
              <pre className="wrap-anywhere min-w-0 flex-1 select-all whitespace-pre-wrap font-mono text-foreground text-xs">
                {command}
              </pre>
              <CopyButton
                text={command}
                label={`Copy the command for ${AGENT_NAMES[agent as Agent]}`}
                size="icon-sm"
              />
            </div>
          </div>
        ))}
      {enabled && agents.includes("cursor") && (
        <p>In {AGENT_NAMES.cursor}, install it on the Customize page.</p>
      )}
    </div>
  )
}
