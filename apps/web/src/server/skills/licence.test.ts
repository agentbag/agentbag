import { readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "vitest"
import { licenceOf } from "./licence"

const PACKAGES = join(import.meta.dirname, "../../../node_modules")

/** The licence of a package that is installed here. */
const installed = (name: string) =>
  readFileSync(join(PACKAGES, name, "LICENSE"), "utf8")
const MIT = installed("modern-tar")
const APACHE = installed("class-variance-authority")
const BSD = `Copyright 2026 Ada\n\nRedistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
%THIRD%
THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES ARE DISCLAIMED, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
`
const THIRD =
  "3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission."

test("a licence that lets us pass a skill on is known by its words", () => {
  expect(licenceOf(MIT)).toBe("MIT")
  expect(licenceOf(MIT.replaceAll("\n", "\r\n"))).toBe("MIT")
  expect(licenceOf(APACHE)).toBe("Apache-2.0")
  expect(licenceOf(BSD.replace("%THIRD%", ""))).toBe("BSD-2-Clause")
  expect(licenceOf(BSD.replace("%THIRD%", THIRD))).toBe("BSD-3-Clause")
})

test.each([
  ["nothing", ""],
  ["only a name", "MIT"],
  ["other rights", "Copyright 2026 Ada. All rights reserved."],
  ["MIT with a condition in front", `Not for commercial use.\n\n${MIT}`],
  ["MIT with a condition after it", `${MIT}\nYou may not sell the Software.`],
  ["MIT with a word less", MIT.replace("sublicense,", "")],
  ["Apache with a condition after it", `${APACHE}\n"Commons Clause" applies.`],
  [
    "Creative Commons for no commercial use",
    `Attribution-NonCommercial 4.0 International\n${"words ".repeat(3_000)}`,
  ],
  [
    "Creative Commons that binds what is made of it",
    `Attribution-ShareAlike 4.0 International\n${"words ".repeat(3_000)}`,
  ],
])("%s is no such licence", (_, text) => {
  expect(licenceOf(text)).toBeNull()
})
