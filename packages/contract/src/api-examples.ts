import type { z } from "zod"
import type * as api from "./api.ts"

type SchemaName = Extract<
  keyof typeof api,
  `${string}${"Request" | "Response" | "Params"}`
>

const bagId = "0199b3b0-7c1e-7d5a-9f00-1234567890ab"
const machineId = "0199b3b0-7c1e-7d5a-9f00-1234567890ac"
const changeId = "0199b3b0-7c1e-7d5a-9f00-1234567890ad"
const versionId = "0199b3b0-7c1e-7d5a-9f00-1234567890af"
const shaA = "a".repeat(64)
const shaB = "b".repeat(64)
const tag = "c".repeat(64)

const account = {
  id: "0199b3b0-7c1e-7d5a-9f00-1234567890ae",
  email: "ada@example.com",
}
const machine = {
  id: machineId,
  name: "ada-laptop",
  bagId,
  readOnly: false,
  agentsOff: ["codex"],
  partsOff: ["memory", "plugins"],
  parts: ["skills", "instructions", "mcp", "hooks", "memory", "plugins"],
}
const bag = {
  id: bagId,
  name: "Personal",
  slug: "personal",
  seq: 12,
  readOnly: false,
}
const skillUpdates = {
  enabled: true,
  agents: ["codex" as const, "copilot" as const],
  dailyCap: 3,
}
const newVersion = { seq: 13, tag }
const conflict = {
  path: "skills/code-review/SKILL.md",
  winner: "incoming",
  kept: { sha256: shaA, size: 1200 },
  replaced: { deleted: true as const },
}

/** One valid value for every schema of `/api/v1`, by the schema's name. */
export const API_EXAMPLES = {
  BagParams: { id: bagId },
  BlobParams: { id: bagId, sha256: shaA },
  VersionParams: { id: bagId, seq: 12 },
  BagPackParams: { id: bagId, slug: "design" },

  DeviceCodeRequest: {
    installationId: "3f0c8a52-5d0e-4c8e-9a57-2f6f1f0f7b11",
    machine: {
      name: "ada-laptop",
      os: "win32",
      agents: ["claude", "codex"],
      cliVersion: "1.0.0",
    },
  },
  DeviceCodeResponse: {
    deviceCode: "device-code",
    userCode: "BCDF-GHJK",
    verificationUri: "https://agentbag.dev/device",
    verificationUriComplete: "https://agentbag.dev/device?code=BCDF-GHJK",
    expiresIn: 900,
    interval: 5,
  },
  DeviceTokenRequest: { deviceCode: "device-code" },
  DeviceTokenResponse: { token: "machine-token", machineId, bagId, account },
  LogoutRequest: {},
  LogoutResponse: undefined,
  MeRequest: {},
  MeResponse: {
    account,
    plan: "free",
    limits: {
      maxFileBytes: 524_288,
      maxBagFiles: 2_000,
      maxBagBytes: 26_214_400,
      maxAccountBytes: 104_857_600,
      bags: 1,
      machines: null,
      historyDays: 30,
    },
    machine,
    skillUpdates,
  },
  UpdateMachineRequest: {
    name: "ada-laptop",
    agents: ["claude", "codex", "copilot"],
    bagId,
    agentReports: [
      {
        agent: "claude",
        state: "synced",
        writtenAt: "2026-12-28T10:00:00.000Z",
      },
      { agent: "codex", state: "off", sharedWith: ["copilot"] },
      { agent: "copilot", state: "new" },
    ],
    agentChoice: { agent: "codex", on: false },
    partReports: [
      { part: "skills", state: "synced" },
      { part: "memory", state: "off" },
    ],
    partChoice: { part: "memory", on: true },
  },
  UpdateMachineResponse: machine,
  UpdateSkillUpdatesRequest: skillUpdates,
  UpdateSkillUpdatesResponse: skillUpdates,

  ListBagsRequest: {},
  ListBagsResponse: { bags: [bag] },
  CreateBagRequest: { name: "Work" },
  CreateBagResponse: { ...bag, name: "Work", slug: "work", seq: 0 },
  BagHeadRequest: { baseSeq: 12, baseId: versionId },
  BagHeadResponse: {
    seq: 12,
    tag,
    resolvedTag: shaB,
    versionId,
    isBaseKnown: true,
  },
  ResolvedBagRequest: { baseSeq: 12, baseId: versionId },
  ResolvedBagResponse: {
    seq: 12,
    tag,
    resolvedTag: shaB,
    versionId,
    isBaseKnown: true,
    own: {
      "skills/code-review/SKILL.md": { sha256: shaA, size: 1200 },
      "skills/design/notes.md": { deleted: true },
    },
    packs: [{ slug: "design", version: "1.2.0" }],
    files: {
      "skills/code-review/SKILL.md": {
        sha256: shaA,
        size: 1200,
        source: "own",
      },
      "hooks/scripts/format.sh": {
        sha256: shaB,
        size: 80,
        exec: true as const,
        source: "design",
      },
    },
    skipped: [
      { path: "skills/Code-Review/notes.md", reason: "case", source: "design" },
    ],
  },
  MissingBlobsRequest: { sha256: [shaA, shaB] },
  MissingBlobsResponse: { missing: [shaB] },
  PutBlobRequest: new Uint8Array([104, 105]),
  PutBlobResponse: undefined,
  FetchBlobsRequest: { sha256: [shaA, shaB] },
  FetchBlobsResponse: {
    blobs: [{ sha256: shaA, data: "aGk=" }],
    rest: [shaB],
  },
  PushVersionRequest: {
    changeId,
    baseSeq: 12,
    baseId: versionId,
    changes: [
      {
        path: "skills/code-review/SKILL.md",
        op: "put",
        sha256: shaA,
        size: 1200,
      },
      { path: "skills/design/notes.md", op: "delete" },
      { path: "skills/design/SKILL.md", op: "reset" },
    ],
    message: "Tighten the review checklist",
  },
  PushVersionResponse: {
    ...newVersion,
    created: true,
    conflicts: [conflict],
    versionId,
  },
  ListVersionsRequest: { before: 12, limit: 50 },
  ListVersionsResponse: {
    versions: [
      {
        ...newVersion,
        kind: "sync",
        message: null,
        createdAt: "2026-12-28T10:00:00.000Z",
        machine: { id: machineId, name: "ada-laptop" },
        restoredSeq: null,
        conflicts: [conflict],
      },
    ],
  },
  RestoreVersionRequest: {
    changeId,
    path: "skills/code-review/SKILL.md",
    from: "replaced",
  },
  RestoreVersionResponse: newVersion,

  ListPacksRequest: {},
  ListPacksResponse: {
    packs: [
      {
        slug: "design",
        name: "Design",
        summary: "Screens that follow one design system.",
        tier: "free",
        agents: ["claude", "codex", "copilot"],
        latestVersion: "1.2.0",
        changelog: "Rules for empty states.",
        canAdd: true,
      },
    ],
  },
  AddPackRequest: { changeId, slug: "design", pin: "1.2.0" },
  AddPackResponse: newVersion,
  RemovePackRequest: { changeId },
  RemovePackResponse: newVersion,
} satisfies { [Name in SchemaName]: z.output<(typeof api)[Name]> }
