import { BAG_PARTS, PART_NAMES } from "@agentbag/contract"
import type { list } from "./machines"

type Installed = Awaited<ReturnType<typeof list>>[number]

/** The parts of the bag, with what the user chose for a machine. */
export function partsOf({ partsOff, partReports }: Installed) {
  return BAG_PARTS.map((id) => ({
    id,
    /** The tool there speaks of its parts, and not of this one: it is older. */
    isUnknownThere:
      partReports !== null && !partReports.some(({ part }) => part === id),
    name: PART_NAMES[id],
    /** What the user chose. The machine follows at its next sync. */
    on: !partsOff.includes(id),
    /** What the tool did last. Known values: `PART_STATES`. */
    state: partReports?.find(({ part }) => part === id)?.state ?? null,
  }))
}
