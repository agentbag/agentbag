import type { Agent, FileEntry } from "@agentbag/contract"
import type { Home } from "../home.ts"
import type { Io } from "../io.ts"
import type { Item, Ledger, Note, State } from "../state.ts"

/** What the adapters work with during one command. */
export type Place = {
  io: Io
  home: Home
  state: State
  ledger: Ledger
  maxFileBytes: number
  /**
   * The setup is being made: instructions that are not in our block yet are
   * taken as the agent's own part of it.
   */
  isSetup: boolean
  /** Parts of the bag of which nothing is read or written. */
  partsOff: readonly string[]
  /** All agents that are on, to find a plugin that several of them have. */
  peers?: readonly Agent[]
}

/** One file of the bag as a place on this machine holds it. */
export type Found = {
  path: string
  /** What the bag file would be. */
  entry: FileEntry
  bytes: Uint8Array
  /** What is on disk, to tell whether it changed. */
  hash: string
  mtimeMs: number
  /** Its name in the agent's settings. */
  key?: string | undefined
  /** What the settings say in canonical form, without secrets. */
  read?: string | undefined
  /** The user's text, not in our block yet. */
  isOutside?: true
}

export type Scan = {
  /** Tells the folder from a later one at the same path. */
  identity: string | null
  /** The place exists, so what is missing from it was removed. */
  isThere: boolean
  found: Map<string, Found>
  /** Paths that this scan could not judge: neither there nor gone. */
  isUnclear: (path: string) => boolean
  /** Paths of what is there and not in `found`, unclear or only the user's. */
  passedOver?: string[]
  notes: Note[]
  /** A settings file that could not be read, so what it holds is not known. */
  unread?: { file: string; why: string }
}

export type Operation = {
  path: string
  current: Found | undefined
  item: Item | undefined
  /** `null` removes it. */
  next: { entry: FileEntry; bytes: Uint8Array } | null
  /** What is there is the user's and is nowhere else, so a copy is kept. */
  isOwn?: boolean
}

export type Outcome =
  | {
      kind: "done"
      hash: string
      key?: string
      read?: string
      note?: string
      /** The user had it already, so it is not ours to take away. */
      wasThere?: true
    }
  /** It could not be written now. */
  | { kind: "refused"; why: string }
  /** The agent has no way to hold it. */
  | { kind: "unsupported"; why: string }

/**
 * A place that holds files of the bag: a folder, or one part of an agent's
 * settings. Two agents may share one.
 */
export interface Source {
  /** The same on every run: kind, agent and location. */
  readonly id: string
  readonly agent: Agent | null
  /** For the user. */
  readonly label: string
  belongs(path: string): boolean
  /** Whether a file that belongs here is for this agent. */
  takes(path: string, bytes: Uint8Array): boolean
  scan(): Promise<Scan>
  /** Does removals first. `packs` is the order of the bag's packs. */
  commit(
    operations: Operation[],
    packs: string[]
  ): Promise<Map<string, Outcome>>
}

export type Captured = { agent: Agent; sources: Map<Source, Scan> }

/** The files of a bag as this machine should have them, with their bytes. */
export type ResolvedFiles = {
  entries: Map<string, FileEntry>
  /** Known to the server but not to us: never written and never removed. */
  unknown: ReadonlySet<string>
  packs: string[]
  /** The machine sends nothing, so what the bag lacks is only here. */
  isReadOnly: boolean
  bytesOf: (entry: FileEntry) => Uint8Array | undefined
}

export type Applied = {
  written: string[]
  removed: string[]
  /** Paths that are not as the bag has them. */
  behind: string[]
  notes: Note[]
}

export interface Adapter {
  readonly agent: Agent
  detect(): Promise<boolean>
  root(): string
  sources(): Promise<Source[]>
  capture(): Promise<Captured>
  apply(files: ResolvedFiles, ledger: Ledger): Promise<Applied>
}
