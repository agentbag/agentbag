export type Limits = {
  maxFileBytes: number
  maxBagFiles: number
  maxBagBytes: number
  /** `null` means no limit. */
  maxAccountBytes: number | null
}

/** The server's defaults. The command line tool reads its limits from `/me`. */
export const DEFAULT_LIMITS: Limits = {
  maxFileBytes: 524_288,
  maxBagFiles: 2_000,
  maxBagBytes: 26_214_400,
  maxAccountBytes: 104_857_600,
}

export const MAX_PACK_SKILLS = 12
export const MAX_PATH_LENGTH = 512
export const BLOB_FETCH_BATCH = 50
export const BLOB_MISSING_BATCH = 500
/** The most changes in one push: every file of a full bag moved. */
export const MAX_PUSH_CHANGES = 4_000
/** How often a day one machine may start an agent to improve skills. */
export const DEFAULT_SKILL_UPDATE_RUNS = 3
export const MAX_SKILL_UPDATE_RUNS = 10
