export const PLANS = ["free", "pro"] as const
export type Plan = (typeof PLANS)[number]

/** `null` means no limit. */
export type PlanLimits = {
  bags: number | null
  machines: number | null
  historyDays: number
  maxAccountBytes: number
  paidPacks: boolean
  skillUpdates: boolean
}

export const PLAN_LIMITS: Record<Plan, PlanLimits> = {
  free: {
    bags: 1,
    machines: 2,
    historyDays: 30,
    maxAccountBytes: 104_857_600,
    paidPacks: false,
    skillUpdates: false,
  },
  pro: {
    bags: null,
    machines: null,
    historyDays: 365,
    maxAccountBytes: 1_073_741_824,
    paidPacks: true,
    skillUpdates: true,
  },
}

/** Amounts are in cents. */
export const PRICES = {
  monthly: { amount: 900, currency: "USD" },
  yearly: { amount: 7900, currency: "USD" },
} as const
