import { PRODUCT_NAME } from "@agentbag/contract"

export const pageHead = (title: string) => () => ({
  meta: [{ title: `${title} - ${PRODUCT_NAME}` }],
})
