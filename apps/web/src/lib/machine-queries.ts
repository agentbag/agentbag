import type { BagPart } from "@agentbag/contract"
import {
  queryOptions,
  useMutation,
  useMutationState,
  useQueryClient,
} from "@tanstack/react-query"
import { redirect } from "@tanstack/react-router"
import { toast } from "sonner"
import {
  chooseAgent,
  choosePart,
  machineScreen,
} from "@/server/functions/machines"
import {
  setSkillUpdates,
  skillUpdateSettings,
} from "@/server/functions/skill-updates"
import { BAG_KEY } from "./bag-queries"
import { NO_ANSWER, useAction } from "./use-action"

// Under the key of the bags: a sync changes both.
export const machinesQuery = queryOptions({
  queryKey: [...BAG_KEY, "machines"],
  queryFn: () => machineScreen(),
  retry: false,
})

export const skillUpdatesQuery = queryOptions({
  queryKey: [...BAG_KEY, "skill-updates"],
  queryFn: async () => {
    const answer = await skillUpdateSettings()
    if (answer.status !== "ok") throw new Error(NO_ANSWER)
    return answer
  },
  retry: false,
})

/**
 * A switch: it shows at once what was clicked, and goes back when the server
 * does not take it. `send` gives the reason why not, or `null`.
 */
function useSwitch<Choice>(
  key: string,
  send: (choice: Choice) => Promise<string | null>
) {
  const act = useAction()
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: [key],
    // One after the other, so that the last click on a switch wins.
    scope: { id: key },
    // Without a connection it fails at once, and does not wait for one.
    networkMode: "always",
    mutationFn: async (choice: Choice) => {
      const done = await act(send(choice))
      const refreshed = queryClient.invalidateQueries({ queryKey: BAG_KEY })
      // Until the page has the answer, the switch shows what was clicked.
      if (done && done.answer === null) return refreshed
      toast.error("Nothing was changed", {
        description: done?.answer ?? NO_ANSWER,
      })
    },
  }).mutate
}

/** The choices that are on their way to the server, the oldest first. */
const useSent = <Choice>(key: string) =>
  useMutationState({
    filters: { mutationKey: [key], status: "pending" },
    select: ({ state }) => state.variables as Choice,
  })

type AgentChoice = { id: string; agent: string; on: boolean }
const AGENT = "choose-agent"

/** Switches an agent of a machine on or off. */
export const useChooseAgent = () =>
  useSwitch<AgentChoice>(AGENT, async (data) =>
    (await chooseAgent({ data }))
      ? null
      : "This agent is not on the machine any more."
  )
export const useSentChoices = () => useSent<AgentChoice>(AGENT)

type PartChoice = { id: string; part: BagPart; on: boolean }
const PART = "choose-part"

/** Switches a part of the bag on or off for a machine. */
export const useChoosePart = () =>
  useSwitch<PartChoice>(PART, async (data) =>
    (await choosePart({ data })) ? null : "This machine is not there any more."
  )
export const useSentPartChoices = () => useSent<PartChoice>(PART)

const SKILL_UPDATES = "skill-updates"

/** Turns the updates of skills after a session on or off, for all machines. */
export const useSwitchSkillUpdates = () =>
  useSwitch<boolean>(SKILL_UPDATES, async (enabled) => {
    const { status } = await setSkillUpdates({ data: { enabled } })
    if (status === "sign_in_required") throw redirect({ to: "/sign-in" })
    if (status === "forbidden_plan") return "Skill updates are part of Pro."
    return status === "ok" ? null : NO_ANSWER
  })
export const useSentSkillUpdates = () => useSent<boolean>(SKILL_UPDATES)
