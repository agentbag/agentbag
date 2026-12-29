import { createServerFn } from "@tanstack/react-start"
import { z } from "zod"
import { Handle } from "@/lib/handles"
import * as bags from "../services/bags"
import { ServiceError } from "../services/errors"
import * as profile from "../services/profile"
import { hideFaults } from "./faults"
import { signedInAccount } from "./signed-in"

/** The handle, the bag that is public, and the bags to choose from. */
export const profileScreen = createServerFn().handler(
  hideFaults(async () => {
    const accountId = await signedInAccount()
    const [current, owned] = await Promise.all([
      profile.get(accountId),
      bags.list(accountId),
    ])
    return { ...current, bags: owned.map(({ id, name }) => ({ id, name })) }
  })
)

export type ProfileScreen = Awaited<ReturnType<typeof profileScreen>>

/** What everybody would see of this bag. `null` when it is gone. */
export const profilePreview = createServerFn()
  .validator(z.strictObject({ bagId: z.uuid() }))
  .handler(
    hideFaults(async ({ data }) => {
      const accountId = await signedInAccount()
      try {
        return await profile.preview(accountId, data.bagId)
      } catch (error) {
        if (error instanceof ServiceError) return null
        throw error
      }
    })
  )

/** The page of a handle, for anybody. */
export const bagPage = createServerFn()
  .validator(z.strictObject({ handle: z.string().max(100) }))
  .handler(hideFaults(({ data }) => profile.publicProfile(data.handle)))

export const saveProfile = createServerFn({ method: "POST" })
  .validator(z.strictObject({ handle: Handle, bagId: z.uuid().nullable() }))
  .handler(
    hideFaults(async ({ data }) => {
      const accountId = await signedInAccount()
      try {
        return await profile.save(accountId, data)
      } catch (error) {
        if (!(error instanceof ServiceError)) throw error
        return { status: "no_bag" as const }
      }
    })
  )
