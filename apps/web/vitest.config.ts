import { randomBytes } from "node:crypto"
import { tanstackStart } from "@tanstack/react-start/plugin/vite"
import viteReact from "@vitejs/plugin-react"
import { configDefaults, defineConfig } from "vitest/config"
import { ownServerDatabaseUrl, testDatabaseUrl } from "./test-database.ts"

const OWN_SERVER = "src/**/*.selfhosted.test.ts"

export default defineConfig({
  resolve: { tsconfigPaths: true },
  plugins: [tanstackStart(), viteReact()],
  test: {
    env: {
      BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
      BETTER_AUTH_URL: "https://agentbag.test",
      LATEST_CLIENT_VERSION: "9.9.9",
      // No test copies the real registry.
      MCP_REGISTRY_URL: "",
    },
    globalSetup: "./test-fresh-database.ts",
    // The edition is a setting of the whole server, so each has its own run.
    projects: [
      {
        test: {
          name: "cloud",
          include: ["src/**/*.test.{ts,tsx}"],
          exclude: [...configDefaults.exclude, OWN_SERVER],
          env: { AGENTBAG_EDITION: "cloud", DATABASE_URL: testDatabaseUrl },
        },
      },
      {
        test: {
          name: "selfhosted",
          include: [OWN_SERVER],
          env: {
            AGENTBAG_EDITION: "selfhosted",
            DATABASE_URL: ownServerDatabaseUrl,
            ACCOUNT_STORAGE_MB: "50",
            // Whatever it says, there is no billing.
            WHOP_API_KEY: "key",
            WHOP_SANDBOX: "maybe",
          },
          globalSetup: "./test-own-server.ts",
        },
      },
    ],
  },
})
