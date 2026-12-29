/**
 * The body of a request, or `null` when it is larger than `max`. It counts the
 * bytes that arrive: a client may leave their number out, or lie.
 */
export async function readBody(
  body: ReadableStream<Uint8Array> | null,
  max: number
) {
  const chunks: Uint8Array[] = []
  let size = 0
  // Leaving the loop cancels the rest.
  for await (const chunk of body ?? []) {
    size += chunk.byteLength
    if (size > max) return null
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}
