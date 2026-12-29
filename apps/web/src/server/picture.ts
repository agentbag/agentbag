/** A larger one would cost the browser much memory, however small its file. */
const MOST_PIXELS_A_SIDE = 2_048

/**
 * The type of a PNG, JPEG or WebP picture, read from its bytes and never from
 * what its sender says. `null` for anything else, and for one with huge sides.
 */
export function pictureType(bytes: Buffer) {
  const found = png(bytes) ?? jpeg(bytes) ?? webp(bytes)
  if (!found) return null
  const { type, sides } = found
  return sides.every((side) => side > 0 && side <= MOST_PIXELS_A_SIDE)
    ? type
    : null
}

const PNG_START = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex")

function png(bytes: Buffer) {
  if (bytes.length < 33 || !bytes.subarray(0, 16).equals(PNG_START)) return null
  const sides = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]
  return { type: "image/png", sides }
}

/** The parts of the file up to the one that says how large the picture is. */
function jpeg(bytes: Buffer) {
  if (bytes.length < 12 || bytes.readUIntBE(0, 3) !== 0xffd8ff) return null
  for (let at = 2; at + 9 <= bytes.length; ) {
    if (bytes[at] !== 0xff) return null
    const marker = bytes[at + 1] ?? 0
    if (marker === 0xff) {
      at += 1
      continue
    }
    const isSize =
      marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)
    if (isSize) {
      const sides = [bytes.readUInt16BE(at + 5), bytes.readUInt16BE(at + 7)]
      return { type: "image/jpeg", sides }
    }
    at += 2 + bytes.readUInt16BE(at + 2)
  }
  return null
}

function webp(bytes: Buffer) {
  const word = (at: number) => bytes.toString("latin1", at, at + 4)
  if (bytes.length < 30 || word(0) !== "RIFF" || word(8) !== "WEBP") return null
  const type = "image/webp"
  switch (word(12)) {
    case "VP8X":
      return {
        type,
        sides: [bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1],
      }
    case "VP8 ":
      return {
        type,
        sides: [
          bytes.readUInt16LE(26) & 0x3fff,
          bytes.readUInt16LE(28) & 0x3fff,
        ],
      }
    case "VP8L": {
      const bits = bytes.readUInt32LE(21)
      return { type, sides: [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1] }
    }
    default:
      return null
  }
}
