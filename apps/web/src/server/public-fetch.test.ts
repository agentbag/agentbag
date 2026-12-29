import type { LookupAddress } from "node:dns"
import https from "node:https"
import { afterEach, expect, test, vi } from "vitest"
import {
  isPublicIp,
  NothingThere,
  publicAddress,
  publicLookup,
  readPublic,
} from "./public-fetch"

afterEach(() => vi.restoreAllMocks())

test("only addresses of the public internet are public", () => {
  for (const address of ["93.184.215.14", "8.8.8.8", "2606:4700::1111"]) {
    expect([address, isPublicIp(address)]).toEqual([address, true])
  }
  for (const address of [
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:8.8.8.8",
    "64:ff9b::7f00:1",
    "fc00::1",
    "fd12::1",
    "fe80::1",
    "ff02::1",
    "2002:7f00:1::",
    "not an address",
  ]) {
    expect([address, isPublicIp(address)]).toEqual([address, false])
  }
})

test("an address that is read is plain https with a name", () => {
  expect(publicAddress("https://example.com/a.png")?.href).toBe(
    "https://example.com/a.png"
  )
  for (const address of [
    "http://example.com/a.png",
    "file:///etc/passwd",
    "data:image/png;base64,AAAA",
    "https://example.com:8443/a.png",
    "https://ada:secret@example.com/a.png",
    "https://127.0.0.1/a.png",
    // Other ways to write the same number.
    "https://2130706433/a.png",
    "https://0x7f.1/a.png",
    "https://[::1]/a.png",
    "/a.png",
    "",
  ]) {
    expect([address, publicAddress(address)]).toEqual([address, null])
  }
})

test("a name that stands for this machine is not connected to", async () => {
  const found = await new Promise<[Error | null, string | LookupAddress[]]>(
    (resolve) =>
      publicLookup("localhost", { all: true }, (error, address) =>
        resolve([error, address])
      )
  )
  expect(found).toEqual([new NothingThere("Not a public address"), ""])
  const limits = { accept: "image/png", most: 1_000, wait: 5_000 }
  await expect(readPublic("https://localhost/a.png", limits)).rejects.toThrow(
    "Not a public address"
  )
})

test("an address that is not read makes no request", async () => {
  const request = vi.spyOn(https, "request")
  const limits = { accept: "image/png", most: 1_000, wait: 5_000 }
  await expect(
    readPublic("https://169.254.169.254/latest", limits)
  ).rejects.toThrow("Not an address")
  expect(request).not.toHaveBeenCalled()
})
