import { createServerFn } from "@tanstack/react-start"
import { z } from "zod"
import * as packView from "../services/packView"
import { hideFaults } from "./faults"
import { signedInAccount } from "./signed-in"

/** Every pack, and what the bag does with it. `null` without a bag. */
export const packScreen = createServerFn()
  .validator(z.strictObject({ slug: z.string().max(100).optional() }))
  .handler(
    hideFaults(async ({ data }) =>
      packView.screen(await signedInAccount(), data.slug)
    )
  )

/** What is in one pack, and its releases. `null` when there is no such pack. */
export const packDetail = createServerFn()
  .validator(z.strictObject({ bagId: z.uuid(), slug: z.string().max(100) }))
  .handler(
    hideFaults(async ({ data }) =>
      packView.detail(await signedInAccount(), data)
    )
  )
