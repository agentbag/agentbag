import { z } from "zod"

/**
 * Names that nobody can take for their public page, because the address
 * `/<name>` is a page of the site, or reads like one. Add every new top-level
 * route and every new file in `public/` here: a test compares this list with
 * both.
 */
export const RESERVED_HANDLES: ReadonlySet<string> = new Set([
  // Pages of the site, there now or planned.
  "bag",
  "billing",
  "checkout-frame",
  "device",
  "docs",
  "forgot-password",
  "history",
  "machines",
  "packs",
  "pricing",
  "privacy",
  "public-page",
  "reset-password",
  "security",
  "set-password",
  "sign-in",
  "sign-out",
  "sign-up",
  "skills",
  "terms",
  // Files and technical addresses.
  ".well-known",
  "api",
  "apple-touch-icon.png",
  "assets",
  "auth.md",
  "brand",
  "favicon",
  "favicon.ico",
  "favicon.svg",
  "fonts",
  "healthz",
  "icon-192.png",
  "icon-512.png",
  "images",
  "index",
  "index.md",
  "install.ps1",
  "install.sh",
  "llms-full.txt",
  "llms.txt",
  "mcp",
  "og",
  "robots",
  "robots.txt",
  "site.webmanifest",
  "sitemap",
  "sitemap.xml",
  "static",
  "well-known",
  "www",
  // Names that would pass for ours, or for a page people look for.
  "about",
  "account",
  "admin",
  "agentbag",
  "anthropic",
  "app",
  "auth",
  "blog",
  "claude",
  "claude-code",
  "cli",
  "codex",
  "changelog",
  "contact",
  "copilot",
  "dashboard",
  "download",
  "github",
  "help",
  "home",
  "install",
  "legal",
  "login",
  "logout",
  "mail",
  "microsoft",
  "new",
  "official",
  "openai",
  "press",
  "profile",
  "register",
  "root",
  "settings",
  "signin",
  "signup",
  "status",
  "support",
  "team",
  "webhooks",
  "whop",
])

/** The name in the address of a public page. */
export const Handle = z
  .string()
  .min(3, "Use at least 3 characters.")
  .max(30, "Use at most 30 characters.")
  .regex(/^[a-z0-9-]+$/, "Use only lower-case letters, digits and hyphens.")
  .regex(/^[^-].*[^-]$/, "Start and end with a letter or a digit.")
  .refine((handle) => !RESERVED_HANDLES.has(handle), "This name is reserved.")
