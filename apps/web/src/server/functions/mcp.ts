import { createServerFn } from "@tanstack/react-start"
import { z } from "zod"
import { RUN_KINDS, type RunKind } from "@/lib/mcp-catalog"
import * as mcpCatalogView from "../services/mcpCatalogView"
import { hideFaults } from "./faults"
import { signedInAccount } from "./signed-in"

/** The bag that servers are added to, and how old the catalogue is. */
export const mcpScreen = createServerFn()
  .validator(z.strictObject({ slug: z.string().max(100).optional() }))
  .handler(
    hideFaults(async ({ data }) =>
      mcpCatalogView.screen(await signedInAccount(), data.slug)
    )
  )

const Kind = z.enum(Object.keys(RUN_KINDS) as [RunKind, ...RunKind[]])

/** One page of the catalogue. An empty query is the start of it. */
export const searchMcp = createServerFn()
  .validator(
    z.strictObject({
      bagId: z.uuid(),
      query: z.string().max(200),
      offset: z.int().nonnegative().max(1_000),
      kind: Kind.optional(),
      inBag: z.boolean().optional(),
    })
  )
  .handler(
    hideFaults(async ({ data }) =>
      mcpCatalogView.search(await signedInAccount(), data)
    )
  )

/** One server of the catalogue. `null` when it is not there any more. */
export const mcpDetail = createServerFn()
  .validator(z.strictObject({ bagId: z.uuid(), name: z.string().max(200) }))
  .handler(
    hideFaults(async ({ data }) =>
      mcpCatalogView.detail(await signedInAccount(), data)
    )
  )
