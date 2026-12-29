/** Archives as GitHub makes them, for tests. */
import { gzipSync } from "node:zlib"
import { packTar } from "modern-tar"

export const COMMIT = "0123456789abcdef0123456789abcdef01234567"

export type TestEntry = {
  /** Under the archive's top folder. */
  name?: string
  /** The whole name, for one that GitHub would not write. */
  raw?: string
  text?: string | Uint8Array
  type?: "symlink" | "link"
  link?: string
}

/** The archive of a repository at `COMMIT`, whose id its first header names. */
export async function archiveOf(entries: TestEntry[], commit = COMMIT) {
  const id = `52 comment=${commit}\n`
  const tar = await packTar([
    {
      header: {
        name: "pax_global_header",
        type: "pax-global-header",
        size: id.length,
      },
      body: id,
    },
    { header: { name: "top/", type: "directory", size: 0 } },
    ...entries.map(({ name, raw, text = "", type, link }) => {
      const body = Buffer.from(text)
      const path = raw ?? `top/${name}`
      return type
        ? { header: { name: path, type, linkname: link, size: 0 } }
        : { header: { name: path, type: "file", size: body.length }, body }
    }),
  ] as Parameters<typeof packTar>[0])
  return streamOf(gzipSync(tar))
}

export function streamOf(bytes: Uint8Array) {
  return new Blob([new Uint8Array(bytes)]).stream()
}

export const OTHER_COMMIT = "89abcdef0123456789abcdef0123456789abcdef"

export const MIT = `MIT License

Copyright (c) 2026 Ada

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`

/** Any number, as long as every test file that publishes a catalogue uses it. */
const CATALOGUE_TURN = 20261229

/**
 * The catalogue is published as a whole, and the test files share one
 * database: a file that publishes its own takes away what another one counts
 * on. A file that depends on its catalogue holds this for as long as it runs,
 * so such files take turns. Returns what gives the turn back.
 */
export async function holdCatalogue(client: {
  reserve(): Promise<{
    unsafe(query: string): PromiseLike<unknown>
    release(): void
  }>
}) {
  const own = await client.reserve()
  await own.unsafe(`select pg_advisory_lock(${CATALOGUE_TURN})`)
  return async () => {
    await own.unsafe(`select pg_advisory_unlock(${CATALOGUE_TURN})`)
    own.release()
  }
}
