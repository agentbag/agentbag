import type { OpenLicence } from "./licence.ts"

/** Where some of the catalogue's skills come from. */
export type SkillSource = {
  /** `owner/name` on GitHub. */
  repository: string
  author: string
  /** All 40 characters. */
  commit: string
  /** What the licence says, in the repository or in each skill's folder. */
  licence: OpenLicence
  /** The folder that the skills are in. */
  folder: string
  /** Their folders in it. The others are left out on purpose. */
  skills: string[]
}

/**
 * Kept short: agents choose worse among many skills. The licence of each source
 * was read at its commit. Nothing here moves by itself: a newer commit is a
 * change to this file, looked at like any other.
 *
 * Left out, though many use them:
 * - vercel-labs/agent-skills has no licence text, only the word in its README;
 * - pbakaus/impeccable has files over our limit;
 * - shadcn-ui/ui has pictures in its skill, and we pass on text only;
 * - trailofbits/skills is share-alike;
 * - skills that only point to another skill, such as mattpocock's "grill-me".
 */
export const SOURCES: SkillSource[] = [
  {
    repository: "anthropics/skills",
    author: "Anthropic",
    commit: "719bc4d770751e89b8937629f83a2f87bcdef070",
    // Each skill has a licence file of its own; the repository has none.
    licence: "Apache-2.0",
    folder: "skills",
    skills: [
      "docx",
      "frontend-design",
      "mcp-builder",
      "pdf",
      "pptx",
      "skill-creator",
      "webapp-testing",
      "xlsx",
    ],
  },
  {
    repository: "obra/superpowers",
    author: "Jesse Vincent",
    commit: "522986dabe61efd8bee711a6ffe30df679cf6195",
    licence: "MIT",
    folder: "skills",
    skills: [
      "brainstorming",
      "executing-plans",
      "finishing-a-development-branch",
      "receiving-code-review",
      "requesting-code-review",
      "subagent-driven-development",
      "systematic-debugging",
      "test-driven-development",
      "using-git-worktrees",
      "verification-before-completion",
      "writing-plans",
      "writing-skills",
    ],
  },
  {
    repository: "mattpocock/skills",
    author: "Matt Pocock",
    commit: "558baad362af1352fb24c7998d758ba15ed8d581",
    licence: "MIT",
    folder: "skills",
    skills: [
      "engineering/codebase-design",
      "engineering/diagnosing-bugs",
      "engineering/domain-modeling",
      "engineering/prototype",
      "engineering/research",
      "engineering/tdd",
      "productivity/grilling",
      "productivity/handoff",
      "productivity/writing-for-agents",
    ],
  },
  {
    repository: "addyosmani/agent-skills",
    author: "Addy Osmani",
    commit: "702dac3bb2282d8c88c003acb15070e21331cd08",
    licence: "MIT",
    folder: "skills",
    skills: [
      "accessibility-engineering",
      "api-and-interface-design",
      "deprecation-and-migration",
      "documentation-and-adrs",
      "observability-and-instrumentation",
      "performance-optimization",
      "security-and-hardening",
      "shipping-and-launch",
    ],
  },
  {
    repository: "getsentry/skills",
    author: "Sentry",
    commit: "6bc9c0e69772c3511c424a063e78f396566927dd",
    licence: "Apache-2.0",
    folder: "skills",
    // Not "security-review": it holds text under a share-alike licence.
    skills: ["find-bugs", "gha-security-review", "skill-scanner"],
  },
  {
    repository: "supabase/agent-skills",
    author: "Supabase",
    commit: "c9be0e931b7930f7d02126d04774d904c381e7d7",
    licence: "MIT",
    folder: "skills",
    skills: ["supabase", "supabase-postgres-best-practices"],
  },
  {
    repository: "cloudflare/skills",
    author: "Cloudflare",
    commit: "632f781b4a1f889050af7dbf70e83375135ba1ad",
    licence: "Apache-2.0",
    folder: "skills",
    skills: [
      "cloudflare",
      "durable-objects",
      "web-perf",
      "workers-best-practices",
      "wrangler",
    ],
  },
  {
    repository: "expo/skills",
    author: "Expo",
    commit: "759923e0f388dbdab41d014a47fbf87a74bf6621",
    licence: "MIT",
    folder: "plugins/expo/skills",
    skills: [
      "eas-workflows",
      "expo-data-fetching",
      "expo-native-ui",
      "expo-router",
      "expo-upgrade",
    ],
  },
  {
    repository: "antfu/skills",
    author: "Anthony Fu",
    commit: "33347c73b1227a4e15ee653fc4d617ac2e820b86",
    licence: "MIT",
    folder: "skills",
    skills: ["nuxt", "pinia", "pnpm", "vite", "vitest", "vue"],
  },
  {
    repository: "microsoft/playwright-cli",
    author: "Microsoft",
    commit: "e21cc1fbaaff0f57dedc4e1a07f174978f729403",
    licence: "Apache-2.0",
    folder: "skills",
    skills: ["playwright-cli"],
  },
  {
    repository: "vercel-labs/agent-browser",
    author: "Vercel",
    commit: "e461e8e92fc8b90d1952259f52b0351045ee6594",
    licence: "Apache-2.0",
    folder: "skills",
    skills: ["agent-browser"],
  },
]
