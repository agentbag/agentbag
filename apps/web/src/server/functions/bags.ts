import { createServerFn } from "@tanstack/react-start"
import { z } from "zod"
import { BagName } from "@/lib/names"
import * as bags from "../services/bags"
import { ServiceError } from "../services/errors"
import { hideFaults } from "./faults"
import { signedInAccount } from "./signed-in"

const BagId = z.uuid()

/** `no_room` when the plan has no place for one more. */
export const createBag = createServerFn({ method: "POST" })
  .validator(z.strictObject({ name: BagName }))
  .handler(
    hideFaults(async ({ data }) => {
      const accountId = await signedInAccount()
      try {
        const { slug } = await bags.create(accountId, null, data.name)
        return { status: "created" as const, slug }
      } catch (error) {
        if (error instanceof ServiceError && error.code === "forbidden_plan") {
          return { status: "no_room" as const }
        }
        throw error
      }
    })
  )

/** `false` when the bag is gone already. */
export const renameBag = createServerFn({ method: "POST" })
  .validator(z.strictObject({ id: BagId, name: BagName }))
  .handler(
    hideFaults(async ({ data }) => {
      const accountId = await signedInAccount()
      return unlessGone(async () => {
        await bags.rename(accountId, data.id, data.name)
        return true
      }, false)
    })
  )

export const deleteBag = createServerFn({ method: "POST" })
  .validator(z.strictObject({ id: BagId }))
  .handler(
    hideFaults(async ({ data }) => {
      const accountId = await signedInAccount()
      return unlessGone(() => bags.remove(accountId, data.id), {
        status: "gone" as const,
      })
    })
  )

async function unlessGone<Answer, Gone>(
  work: () => Promise<Answer>,
  gone: Gone
) {
  try {
    return await work()
  } catch (error) {
    if (error instanceof ServiceError && error.code === "not_found") return gone
    throw error
  }
}
