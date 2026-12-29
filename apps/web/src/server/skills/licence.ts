import { createHash } from "node:crypto"

/** The licences that let us pass a skill on, by their SPDX names. */
export const OPEN_LICENCES = [
  "MIT",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "CC0-1.0",
  "CC-BY-4.0",
] as const
export type OpenLicence = (typeof OPEN_LICENCES)[number]

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()

const MIT = words(`Permission is hereby granted, free of charge, to any person
  obtaining a copy of this software and associated documentation files (the
  "Software"), to deal in the Software without restriction, including without
  limitation the rights to use, copy, modify, merge, publish, distribute,
  sublicense, and/or sell copies of the Software, and to permit persons to whom
  the Software is furnished to do so, subject to the following conditions: The
  above copyright notice and this permission notice shall be included in all
  copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS
  IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT
  LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE
  AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
  LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
  CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
  SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`)

const ISC = words(`Permission to use, copy, modify, and/or distribute this
  software for any purpose with or without fee is hereby granted, provided that
  the above copyright notice and this permission notice appear in all copies. THE
  SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD
  TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
  FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
  INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
  OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
  TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
  THIS SOFTWARE.`)

const BSD_START = words(`Redistribution and use in source and binary forms, with
  or without modification, are permitted provided that the following conditions
  are met:`)
// The holder's name stands in the third condition and in the disclaimer.
const BSD =
  /^1 redistributions of source code must retain the above copyright notice this list of conditions and the following disclaimer 2 redistributions in binary form must reproduce the above copyright notice this list of conditions and the following disclaimer in the documentation and or other materials provided with the distribution (3 neither the name of .{1,200}? may be used to endorse or promote products derived from this software without specific prior written permission )?this software is provided by .{1,200}? as is and any express or implied warranties .{1,1200} even if advised of the possibility of such damage$/

/** Of the words from "Terms and conditions" to "End of terms and conditions". */
const APACHE_SHA256 = [
  "d8221a4f10c01c6fa5390685929a5ce31d7264a024162fd3dd4d805c57ce0f43",
  // A common copy with one more "the" in it.
  "31297b05688299a878ea544c5c64ca914e72d5b1c55c9c33cb937a06d2a7a7ee",
]
/** After the terms: how to use them, and who holds the rights, if anything. */
const APACHE_REST =
  /^(?: appendix how to apply the apache license .{1,900}? identification within third party archives)?(?:(?: portions)? copyright .{1,400}? licensed under the apache license version 2 0 .{1,600}? limitations under the license)?$/
const APACHE =
  /^apache license version 2 0 january 2004(?: https? www apache org licenses)? (terms and conditions for use reproduction and distribution .+? end of terms and conditions)(.*)$/

/**
 * The licence that a text is, word by word. `null` for any other text, also for
 * a known licence with conditions added to it or taken out.
 */
export function licenceOf(text: string): OpenLicence | null {
  const all = words(text)
  if (endsAfterTitle(text, MIT)) return "MIT"
  if (endsAfterTitle(text, ISC)) return "ISC"

  const bsd = all.indexOf(BSD_START)
  if (bsd >= 0 && isTitle(text, "Redistribution and use")) {
    const [found, third] = BSD.exec(all.slice(bsd + BSD_START.length + 1)) ?? []
    if (found) return third ? "BSD-3-Clause" : "BSD-2-Clause"
  }

  const [, terms, rest = ""] = APACHE.exec(all) ?? []
  if (terms) {
    const hash = createHash("sha256").update(terms).digest("hex")
    return APACHE_SHA256.includes(hash) && APACHE_REST.test(rest)
      ? "Apache-2.0"
      : null
  }

  if (/^(?:creative commons )?(?:legal code )?cc0 1 0 universal /.test(all)) {
    return all.length > 5_000 ? "CC0-1.0" : null
  }
  if (/^(?:creative commons )?attribution 4 0 international /.test(all)) {
    return all.length > 10_000 ? "CC-BY-4.0" : null
  }
  return null
}

/** Whether only a title and who holds the rights stand before these words. */
function endsAfterTitle(text: string, terms: string) {
  if (!words(text).endsWith(terms)) return false
  return isTitle(
    text,
    terms.startsWith("permission to") ? "Permission to use" : "Permission is"
  )
}

function isTitle(text: string, start: string) {
  const at = text.search(new RegExp(start.replaceAll(" ", "\\s+"), "i"))
  return text
    .slice(0, Math.max(at, 0))
    .split("\n")
    .every((line) =>
      /^[\s#*>"]*$|licen[cs]e(?: \((?:MIT|ISC)\))?[\s*]*$|copyright|\(c\)|©|^\s*all rights reserved\.?\s*$/i.test(
        line
      )
    )
}
