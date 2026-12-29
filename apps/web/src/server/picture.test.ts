import { expect, test } from "vitest"
import { pictureType } from "./picture"

const bytes = (hex: string, length = 40) =>
  Buffer.concat([Buffer.from(hex.replaceAll(" ", ""), "hex")], length)

const png = (side: string) =>
  bytes(`89504e470d0a1a0a 0000000d 49484452 ${side} ${side} 0806000000`)
// A comment stands before the part with the size, and the marker is filled up.
const jpeg = (side: string) =>
  bytes(`ffd8 fffe0004abcd ffffc0 0011 08 ${side} ${side} 03`)
const RIFF = "52494646 00000000 57454250"

test("a picture is known by its bytes", () => {
  expect(pictureType(png("00000040"))).toBe("image/png")
  expect(pictureType(jpeg("0040"))).toBe("image/jpeg")
  for (const [chunk, rest] of [
    ["56503858", "0a000000 00000000 3f0000 3f0000"],
    ["56503820", "00000000 000000 9d012a 4000 4000"],
    ["5650384c", "00000000 2f 3fc00f00"],
  ]) {
    expect(pictureType(bytes(`${RIFF} ${chunk} ${rest}`))).toBe("image/webp")
  }
})

test("anything else, and one with huge or no sides, is no picture", () => {
  for (const none of [
    Buffer.alloc(0),
    Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>"),
    Buffer.from("<!doctype html><title>Not found</title>".padEnd(60)),
    Buffer.from("GIF89a".padEnd(60)),
    png("00000040").subarray(0, 20),
    png("00000000"),
    png("0000ffff"),
    jpeg("4000"),
    // It ends before it says how large it is.
    bytes("ffd8 fffe0004abcd", 12),
    bytes(`${RIFF} 41414141`),
  ]) {
    expect(pictureType(none)).toBeNull()
  }
})
