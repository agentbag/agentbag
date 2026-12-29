import { createTarDecoder } from "modern-tar"

export type ArchiveLimits = {
  /** What is downloaded. */
  maxArchiveBytes: number
  /** What comes out of it, also what is not kept. */
  maxUnpackedBytes: number
  maxEntries: number
  maxFileBytes: number
  maxKeptBytes: number
  maxKeptFiles: number
}

/** A file, or what stands in the place of one that is not read. */
export type ArchiveEntry =
  | { path: string; kind: "file"; bytes: Uint8Array }
  | { path: string; kind: "link" }
  | { path: string; kind: "too-large" }

export class ArchiveError extends Error {
  readonly reason: "too_large" | "broken"

  constructor(reason: "too_large" | "broken", message: string) {
    super(message)
    this.name = "ArchiveError"
    this.reason = reason
  }
}

const COMMIT = /^[0-9a-f]{40}$/

/**
 * Reads a repository's archive (`.tar.gz`) as GitHub makes it, in memory: nothing
 * is written to a disk. `wants` picks files by their path in the repository. An
 * archive that is over a limit, or that no `git archive` makes, is refused whole.
 */
export async function readArchive(
  body: ReadableStream<Uint8Array>,
  limits: ArchiveLimits,
  wants: (path: string) => boolean
): Promise<{ commit: string | null; entries: ArchiveEntry[] }> {
  let overLimit: ArchiveError | undefined
  // The streams between here and the end may replace an error by their own.
  const atMost = (max: number) => {
    let size = 0
    return new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength
        if (size > max) {
          overLimit = tooLarge()
          throw overLimit
        }
        controller.enqueue(chunk)
      },
    })
  }
  const unpacked = body
    .pipeThrough(atMost(limits.maxArchiveBytes))
    .pipeThrough(
      new DecompressionStream("gzip") as TransformStream<Uint8Array, Uint8Array>
    )
    .pipeThrough(atMost(limits.maxUnpackedBytes))
    .pipeThrough(createTarDecoder({ strict: true }))

  const entries: ArchiveEntry[] = []
  let commit: string | null = null
  let top: string | undefined
  let count = 0
  let keptBytes = 0
  let keptFiles = 0
  try {
    for await (const { header, body } of unpacked) {
      count += 1
      if (count > limits.maxEntries) throw tooLarge()
      const [first, ...rest] = header.name.replace(/\/$/, "").split("/")
      if (count === 1) {
        top = first
        // `git archive` writes the commit in front of everything else.
        const comment = header.pax?.comment
        commit = comment && COMMIT.test(comment) ? comment : null
      }
      const isFolder = header.type === "directory"
      const isInside = first !== "" && first === top && !rest.includes("..")
      if (!isInside || (rest.length === 0 && !isFolder)) {
        throw new ArchiveError("broken", "A path leaves the archive's folder")
      }

      const path = rest.join("/")
      if (isFolder || !wants(path)) {
        await drain(body)
        continue
      }
      if (header.type !== "file") {
        await drain(body)
        entries.push({ path, kind: "link" })
        continue
      }
      const isOver =
        header.size > limits.maxFileBytes ||
        keptBytes + header.size > limits.maxKeptBytes ||
        keptFiles >= limits.maxKeptFiles
      if (isOver) {
        await drain(body)
        entries.push({ path, kind: "too-large" })
        continue
      }
      keptBytes += header.size
      keptFiles++
      const bytes = new Uint8Array(await new Response(body).arrayBuffer())
      entries.push({ path, kind: "file", bytes })
    }
  } catch (error) {
    if (overLimit) throw overLimit
    if (error instanceof ArchiveError) throw error
    // The caller's own limit on the time.
    if (error instanceof Error && error.name === "TimeoutError") throw error
    throw new ArchiveError("broken", "The archive cannot be read")
  }
  return { commit, entries }
}

/**
 * Reads past a file. Cancelling its body instead makes modern-tar 0.8.7 lose the
 * body of the file after it, which then never ends.
 */
async function drain(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader()
  while (!(await reader.read()).done);
}

function tooLarge() {
  return new ArchiveError("too_large", "The archive holds too much")
}
