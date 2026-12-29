/** This server takes no payments: no screen, no entry in the menu. */
export const BILLING_ENTRIES = [] as const

export const BILLING_KEY = ["billing"] as const

export const usePaidPlan = (): string | null => null

export const readBillingAhead = (_client: unknown) => {}

export const readBillingFirst = async (_client: unknown) => {}
