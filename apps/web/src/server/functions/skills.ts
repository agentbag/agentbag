import { ItemName } from "@agentbag/contract"
import { createServerFn } from "@tanstack/react-start"
import { z } from "zod"
import * as skills from "../services/skills"
import { hideFaults } from "./faults"
import { signedInAccount } from "./signed-in"

const Slug = z.string().min(1).max(100)
const FileName = z.string().min(1).max(512)

/** The catalogue, the skills of our packs, and what the bag has of them. */
export const skillScreen = createServerFn()
  .validator(z.strictObject({ slug: z.string().max(100).optional() }))
  .handler(
    hideFaults(async ({ data }) =>
      skills.screen(await signedInAccount(), data.slug)
    )
  )

export const catalogueSkill = createServerFn()
  .validator(z.strictObject({ id: z.uuid() }))
  .handler(
    hideFaults(async ({ data }) => {
      await signedInAccount()
      return skills.catalogueSkill(data.id)
    })
  )

export const catalogueFile = createServerFn()
  .validator(z.strictObject({ id: z.uuid(), name: FileName }))
  .handler(
    hideFaults(async ({ data }) => {
      await signedInAccount()
      return skills.catalogueFile(data.id, data.name)
    })
  )

const PackSkill = z.strictObject({
  bagId: z.uuid(),
  slug: Slug,
  name: ItemName,
})

/** `locked` for a premium pack that the account may not read. */
export const packSkill = createServerFn()
  .validator(PackSkill)
  .handler(
    hideFaults(async ({ data }) =>
      skills.packSkill(await signedInAccount(), data)
    )
  )

export const packSkillFile = createServerFn()
  .validator(PackSkill.extend({ file: FileName }))
  .handler(
    hideFaults(async ({ data }) =>
      skills.packSkillFile(await signedInAccount(), data)
    )
  )

/** Reads a public repository on GitHub, so it counts for the account. */
export const skillAtAddress = createServerFn({ method: "POST" })
  .validator(z.strictObject({ address: z.string().min(1).max(2000) }))
  .handler(
    hideFaults(async ({ data }) =>
      skills.readAddress(await signedInAccount(), data.address)
    )
  )

/** What updating a skill of the bag would change. `null` without an update. */
export const skillUpdate = createServerFn()
  .validator(z.strictObject({ bagId: z.uuid(), name: ItemName }))
  .handler(
    hideFaults(async ({ data }) =>
      skills.updateOf(await signedInAccount(), data.bagId, data.name)
    )
  )
