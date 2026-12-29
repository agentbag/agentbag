import type { SkillCategory } from "../../lib/skill-categories.ts"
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
  /** The folder that the skills are in. Empty for the repository itself. */
  folder: string
  /**
   * Their folders in it, by what they are about. The others are left out on
   * purpose.
   */
  skills: Partial<Record<SkillCategory, string[]>>
}

/** The skills of a source, each with its path in the repository. */
export function skillsOf({ folder, skills }: SkillSource) {
  return Object.entries(skills).flatMap(([category, names]) =>
    names.map((name) => ({
      category: category as SkillCategory,
      path: folder ? `${folder}/${name}` : name,
    }))
  )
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
 * - trailofbits/skills is share-alike, and hashicorp/agent-skills under the MPL;
 * - openai/skills, angular/skills, remotion-dev/skills and better-auth/skills
 *   have no licence for the whole repository;
 * - astral-sh/agent-plugins offers a choice of two licences, which our check
 *   leaves to a person, and callstackincubator's "react-native-best-practices"
 *   holds pictures;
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
    skills: {
      testing: ["webapp-testing"],
      design: ["frontend-design"],
      agents: ["mcp-builder", "skill-creator"],
      documents: ["docx", "pdf", "pptx", "xlsx"],
    },
  },
  {
    repository: "obra/superpowers",
    author: "Jesse Vincent",
    commit: "522986dabe61efd8bee711a6ffe30df679cf6195",
    licence: "MIT",
    folder: "skills",
    skills: {
      planning: ["brainstorming", "executing-plans", "writing-plans"],
      testing: ["test-driven-development", "verification-before-completion"],
      debugging: ["systematic-debugging"],
      reviews: [
        "finishing-a-development-branch",
        "receiving-code-review",
        "requesting-code-review",
        "using-git-worktrees",
      ],
      agents: ["subagent-driven-development", "writing-skills"],
    },
  },
  {
    repository: "mattpocock/skills",
    author: "Matt Pocock",
    commit: "558baad362af1352fb24c7998d758ba15ed8d581",
    licence: "MIT",
    folder: "skills",
    skills: {
      planning: [
        "engineering/codebase-design",
        "engineering/domain-modeling",
        "engineering/prototype",
        "engineering/research",
        "productivity/grilling",
      ],
      testing: ["engineering/tdd"],
      debugging: ["engineering/diagnosing-bugs"],
      agents: ["productivity/handoff", "productivity/writing-for-agents"],
    },
  },
  {
    repository: "addyosmani/agent-skills",
    author: "Addy Osmani",
    commit: "702dac3bb2282d8c88c003acb15070e21331cd08",
    licence: "MIT",
    folder: "skills",
    skills: {
      planning: ["deprecation-and-migration"],
      debugging: ["performance-optimization"],
      security: ["security-and-hardening"],
      frontend: ["accessibility-engineering"],
      backend: ["api-and-interface-design"],
      infrastructure: [
        "observability-and-instrumentation",
        "shipping-and-launch",
      ],
      documents: ["documentation-and-adrs"],
    },
  },
  {
    repository: "getsentry/skills",
    author: "Sentry",
    commit: "6bc9c0e69772c3511c424a063e78f396566927dd",
    licence: "Apache-2.0",
    folder: "skills",
    // Not "security-review": it holds text under a share-alike licence.
    skills: {
      reviews: ["find-bugs"],
      security: ["gha-security-review", "skill-scanner"],
    },
  },
  {
    repository: "supabase/agent-skills",
    author: "Supabase",
    commit: "c9be0e931b7930f7d02126d04774d904c381e7d7",
    licence: "MIT",
    folder: "skills",
    skills: {
      databases: ["supabase", "supabase-postgres-best-practices"],
    },
  },
  {
    repository: "cloudflare/skills",
    author: "Cloudflare",
    commit: "632f781b4a1f889050af7dbf70e83375135ba1ad",
    licence: "Apache-2.0",
    folder: "skills",
    skills: {
      debugging: ["web-perf"],
      infrastructure: [
        "cloudflare",
        "durable-objects",
        "workers-best-practices",
        "wrangler",
      ],
    },
  },
  {
    repository: "expo/skills",
    author: "Expo",
    commit: "759923e0f388dbdab41d014a47fbf87a74bf6621",
    licence: "MIT",
    folder: "plugins/expo/skills",
    skills: {
      mobile: [
        "eas-workflows",
        "expo-data-fetching",
        "expo-native-ui",
        "expo-router",
        "expo-upgrade",
      ],
    },
  },
  {
    repository: "antfu/skills",
    author: "Anthony Fu",
    commit: "33347c73b1227a4e15ee653fc4d617ac2e820b86",
    licence: "MIT",
    folder: "skills",
    skills: {
      testing: ["vitest"],
      frontend: ["nuxt", "pinia", "vite", "vue"],
      languages: ["pnpm"],
    },
  },
  {
    repository: "microsoft/playwright-cli",
    author: "Microsoft",
    commit: "e21cc1fbaaff0f57dedc4e1a07f174978f729403",
    licence: "Apache-2.0",
    folder: "skills",
    skills: {
      testing: ["playwright-cli"],
    },
  },
  {
    repository: "vercel-labs/agent-browser",
    author: "Vercel",
    commit: "e461e8e92fc8b90d1952259f52b0351045ee6594",
    licence: "Apache-2.0",
    folder: "skills",
    skills: {
      testing: ["agent-browser"],
    },
  },
  {
    repository: "cypress-io/ai-toolkit",
    author: "Cypress",
    commit: "daf599bdfb9cfd4d5fd1ac1fadf7ebac5530b213",
    licence: "MIT",
    folder: "skills",
    skills: {
      testing: ["cypress-author", "cypress-explain"],
    },
  },
  {
    repository: "grafana/skills",
    author: "Grafana Labs",
    commit: "dabe5c7b560e7db1067efd0e9a62be3204cd18e8",
    licence: "Apache-2.0",
    folder: "skills",
    skills: {
      testing: ["grafana-k6/k6"],
      infrastructure: [
        "grafana-core/dashboarding",
        "grafana-core/opentelemetry",
        "grafana-core/promql",
      ],
    },
  },
  {
    repository: "docker/skills",
    author: "Docker",
    commit: "80c327c9d2303393b0604aa04a61bfe84bb0e739",
    licence: "Apache-2.0",
    folder: "skills",
    skills: {
      infrastructure: [
        "docker-build-strategies",
        "docker-compose-patterns",
        "docker-project-foundations",
      ],
    },
  },
  {
    repository: "greensock/gsap-skills",
    author: "GreenSock",
    commit: "aed9cfd3277740755f6bfc1155c7aa645403b760",
    licence: "MIT",
    folder: "skills",
    skills: {
      frontend: [
        "gsap-core",
        "gsap-performance",
        "gsap-react",
        "gsap-scrolltrigger",
        "gsap-timeline",
      ],
    },
  },
  {
    repository: "sveltejs/ai-tools",
    author: "Svelte",
    commit: "0b1b4fca5d3000b15ca0c05ae6528b419f3f108b",
    licence: "MIT",
    folder: "tools/skills",
    skills: {
      frontend: ["svelte-code-writer", "svelte-core-bestpractices"],
    },
  },
  {
    repository: "callstackincubator/agent-skills",
    author: "Callstack",
    commit: "59e9d17446a248b21d86f078fcd0bd2d36db1ca4",
    licence: "MIT",
    folder: "skills",
    skills: {
      mobile: ["react-navigation", "upgrading-react-native"],
    },
  },
  {
    repository: "flutter/agent-plugins",
    author: "Flutter",
    commit: "4525385100af3536abbe04230bcf2fea265ae56d",
    licence: "BSD-3-Clause",
    folder: "skills",
    skills: {
      testing: ["dart-add-unit-test", "flutter-add-widget-test"],
      mobile: [
        "flutter-apply-architecture-best-practices",
        "flutter-build-responsive-layout",
        "flutter-fix-layout-issues",
        "flutter-setup-declarative-routing",
      ],
      languages: ["dart-run-static-analysis"],
    },
  },
  {
    repository: "honojs/skills",
    author: "Hono",
    commit: "e54ce51f6effaeb574ebd2629e89e086e14a2db3",
    licence: "MIT",
    folder: "skills",
    skills: {
      backend: ["hono"],
    },
  },
  {
    repository: "stripe/ai",
    author: "Stripe",
    commit: "335fe82ee80360ef58431ed621446dcc5ecad105",
    licence: "MIT",
    folder: "skills",
    skills: {
      backend: ["stripe-best-practices"],
    },
  },
  {
    repository: "resend/resend-skills",
    author: "Resend",
    commit: "293d255481a8fb8133f8c7b5365f67088d419097",
    licence: "MIT",
    folder: "skills",
    skills: {
      backend: ["email-best-practices", "react-email", "resend"],
    },
  },
  {
    repository: "apollographql/skills",
    author: "Apollo GraphQL",
    commit: "7bb6475737811c4e20d6cee177d582b091ad44e0",
    licence: "MIT",
    folder: "skills",
    skills: {
      backend: ["graphql-operations", "graphql-schema"],
      languages: ["rust-best-practices"],
    },
  },
  {
    repository: "firebase/agent-skills",
    author: "Firebase",
    commit: "0cda37b501bfe644b95e821bbf872de4f6efe820",
    licence: "Apache-2.0",
    folder: "skills",
    skills: {
      security: ["firebase-security-rules-auditor"],
      backend: ["firebase-auth-basics", "firebase-basics"],
      databases: ["firebase-firestore"],
    },
  },
  {
    repository: "dotnet/skills",
    author: "Microsoft",
    commit: "33c0c744b09ba5c8c0f73b0ec12cbedbc8806412",
    licence: "MIT",
    folder: "plugins",
    skills: {
      debugging: ["dotnet-diag/skills/analyzing-dotnet-performance"],
      backend: ["dotnet-aspnetcore/skills/dotnet-webapi"],
      databases: ["dotnet-data/skills/optimizing-ef-core-queries"],
    },
  },
  {
    repository: "prisma/skills",
    author: "Prisma",
    commit: "2e495ae6e31ccd7cbca4433ef0a15b823653ca9a",
    licence: "MIT",
    folder: "",
    skills: {
      databases: [
        "prisma-cli",
        "prisma-client-api",
        "prisma-orm-setup",
        "prisma-upgrade-v7",
      ],
    },
  },
  {
    repository: "neondatabase/agent-skills",
    author: "Neon",
    commit: "7fe7e4b6a1f8782c4c7f479f26c61bba45707fbb",
    licence: "Apache-2.0",
    folder: "skills",
    skills: {
      databases: ["neon-postgres"],
    },
  },
  {
    repository: "planetscale/database-skills",
    author: "PlanetScale",
    commit: "c8f8149737c2928c67c3888dc716d98acb129c14",
    licence: "MIT",
    folder: "skills",
    skills: {
      databases: ["mysql", "postgres"],
    },
  },
  {
    repository: "mongodb/agent-skills",
    author: "MongoDB",
    commit: "8ac2ad547e92e29c2c4e4ceb692088a214e14967",
    licence: "Apache-2.0",
    folder: "skills",
    skills: {
      databases: ["mongodb-query-optimizer", "mongodb-schema-design"],
    },
  },
  {
    repository: "redis/agent-skills",
    author: "Redis",
    commit: "74708dab4b3f81a9845803c3f642a4f7d443af69",
    licence: "MIT",
    folder: "skills",
    skills: {
      databases: ["redis-core", "redis-search"],
    },
  },
  {
    repository: "ClickHouse/agent-skills",
    author: "ClickHouse",
    commit: "2ffc33593fe04ea9325a8e537b3839f6ebb7ad11",
    licence: "Apache-2.0",
    folder: "skills",
    skills: {
      databases: ["clickhouse-best-practices"],
    },
  },
  {
    repository: "samber/cc-skills-golang",
    author: "Samuel Berthe",
    commit: "545e9d9aaf00df6a5ac8ff6c7bb3f977a6621bbf",
    licence: "MIT",
    folder: "skills",
    skills: {
      testing: ["golang-testing"],
      debugging: ["golang-performance"],
      languages: [
        "golang-concurrency",
        "golang-error-handling",
        "golang-project-layout",
      ],
    },
  },
  {
    repository: "huggingface/skills",
    author: "Hugging Face",
    commit: "a36995947892afcd42e27f168c9d9962f54ff273",
    licence: "Apache-2.0",
    folder: "skills",
    skills: {
      agents: [
        "hf-cli",
        "huggingface-gradio",
        "transformers-js",
        "trl-training",
      ],
    },
  },
  {
    repository: "google-gemini/gemini-skills",
    author: "Google",
    commit: "f4f25e3c8b55af599231b0a00f97dfd56d031cb2",
    licence: "Apache-2.0",
    folder: "skills",
    skills: {
      agents: ["gemini-api-dev"],
    },
  },
]
