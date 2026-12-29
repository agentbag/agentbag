import { CreateBagRequest, UpdateMachineRequest } from "@agentbag/contract"
import { z } from "zod"

const LONGEST = 64

const Name = z
  .string()
  .trim()
  .min(1, "Enter a name.")
  .max(LONGEST, `Use at most ${LONGEST} characters.`)

// The rules are the contract's, with words for the person who types.
const readable = "This name has characters that cannot be shown."

export const BagName = Name.refine(
  (name) => CreateBagRequest.safeParse({ name }).success,
  readable
)

export const MachineName = Name.refine(
  (name) => UpdateMachineRequest.safeParse({ name }).success,
  readable
)
