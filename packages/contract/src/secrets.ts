import { type SecretFinding, scanText } from "./secret-text.ts"

export type { SecretFinding }

/**
 * Finds text that looks like a secret. Each finding names the rule and the line,
 * never the value. The verdict never depends on `path`: the server scans a blob
 * without one, and has to agree with the tool.
 */
export function scanForSecrets(
  bytes: Uint8Array,
  _path?: string
): SecretFinding[] {
  const findings = new Map<string, SecretFinding>()
  for (const text of decode(bytes))
    for (const { rule, line } of scanText(text))
      findings.set(`${line} ${rule}`, { rule, line })
  return [...findings.values()].sort((a, b) => a.line - b.line)
}

/** Every way the bytes read as text; none for a real binary file. */
function decode(bytes: Uint8Array): string[] {
  const [first, second] = bytes
  let encodings = ["utf-8"]
  if (first === 0xff && second === 0xfe) encodings = ["utf-16le"]
  else if (first === 0xfe && second === 0xff) encodings = ["utf-16be"]
  // UTF-16 without a mark: every latin character has a zero byte.
  else if (bytes.includes(0)) encodings = ["utf-8", "utf-16le", "utf-16be"]
  return encodings
    .map((encoding) => new TextDecoder(encoding).decode(bytes))
    .filter((text) => !isBinary(text))
}

/** Text has next to no control characters; other data has one in ten bytes. */
function isBinary(text: string): boolean {
  const controls = text.match(/(?![\b\t\n\v\f\r])\p{Cc}/gu)?.length ?? 0
  return controls > text.length / 20
}
