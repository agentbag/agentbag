/** The lowest first: a higher plan has everything of those before it. */
export const PLANS = ["free", "pro", "max"] as const
export type Plan = (typeof PLANS)[number]
export type PaidPlan = Exclude<Plan, "free">

/** `null` means no limit. */
export type PlanLimits = {
  bags: number | null
  machines: number | null
  historyDays: number
  maxAccountBytes: number | null
  paidPacks: boolean
  skillUpdates: boolean
}

export const PLAN_LIMITS = {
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
  max: {
    bags: null,
    machines: null,
    historyDays: 365,
    maxAccountBytes: null,
    paidPacks: true,
    skillUpdates: true,
  },
} satisfies Record<Plan, PlanLimits>

/** Amounts are in cents. */
export const PRICES = {
  pro: {
    monthly: { amount: 900, currency: "USD" },
    yearly: { amount: 7900, currency: "USD" },
  },
  max: {
    monthly: { amount: 1900, currency: "USD" },
    yearly: { amount: 16900, currency: "USD" },
  },
} as const satisfies Record<PaidPlan, object>
