import { randomUUID } from "node:crypto"
import { writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PRODUCT_NAME } from "@agentbag/contract"
import { createTransport } from "nodemailer"
import { limit } from "./services/rateLimits"
import { settings } from "./settings"

export type MailKind =
  "set_password" | "reset_password" | "account_exists" | `notice_${Notice}`

export type Mail = {
  kind: MailKind
  to: string
  subject: string
  text: string
}

const PER_HOUR = 3

function smtpDelivery(smtp: NonNullable<typeof settings.smtp>) {
  const transport = createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.port === 465,
    // The password never travels over an open connection.
    requireTLS: smtp.port !== 465 && Boolean(smtp.auth),
    auth: smtp.auth,
    connectionTimeout: 15_000,
    socketTimeout: 30_000,
  })
  return async ({ to, subject, text }: Mail) => {
    await transport.sendMail({ from: smtp.from, to, subject, text })
  }
}

/** Keeps mail out of the log, because it carries sign-in links. */
async function writeToFile(mail: Mail) {
  const file = join(tmpdir(), `agentbag-mail-${randomUUID()}.txt`)
  const text = `To: ${mail.to}\nSubject: ${mail.subject}\n\n${mail.text}\n`
  await writeFile(file, text, { mode: 0o600 })
  console.log(`SMTP_HOST is not set. Mail written to ${file}`)
}

async function refuse() {
  throw new Error("Mail not sent: SMTP_HOST is not set")
}

function createDelivery(): (mail: Mail) => Promise<void> {
  if (settings.smtp) return smtpDelivery(settings.smtp)
  // Its owner knows, and makes accounts with the account command.
  if (settings.selfHosted && !import.meta.env.DEV) return async () => {}
  return import.meta.env.DEV ? writeToFile : refuse
}

/** Tests replace `deliver` to read the mail. */
export const mailer = { deliver: createDelivery() }

/**
 * Sends a mail, unless the address got enough of this kind in the last hour:
 * anybody can make us write to an address by typing it into a form.
 */
export async function sendMail(mail: Mail) {
  const key = `mail:${mail.kind}:${mail.to.toLowerCase()}`
  const { allowed } = await limit(key, PER_HOUR, 60 * 60)
  if (allowed) await mailer.deliver(mail)
}

/** What an account's owner is told about, in case it was somebody else. */
type Notice =
  "passkey_added" | "machine_added" | "password_changed" | "two_factor_disabled"

const NOTICES: Record<Notice, { subject: string; happened: string }> = {
  passkey_added: {
    subject: `A passkey was added to your ${PRODUCT_NAME} account`,
    happened: "A new passkey can now sign in to your account.",
  },
  machine_added: {
    subject: `A machine was added to your ${PRODUCT_NAME} account`,
    happened: "A machine was signed in to your account.",
  },
  password_changed: {
    subject: `Your ${PRODUCT_NAME} password was changed`,
    happened: "The password of your account was changed.",
  },
  two_factor_disabled: {
    subject: `Two-step login was turned off for ${PRODUCT_NAME}`,
    happened: "Your account no longer asks for a second step at sign-in.",
  },
}

export const isNotice = (kind: string): kind is Notice => kind in NOTICES

/** Goes out in the background: a mail that fails must not undo the change. */
export function sendNotice(to: string, notice: Notice, about = "") {
  const { subject, happened } = NOTICES[notice]
  const text = [
    happened + about,
    "If this was you, there is nothing to do.",
    `If it was not, open ${PRODUCT_NAME} in your browser, choose a new password with "Forgot password?" on the sign-in page, and remove every machine and passkey you do not know.`,
  ].join("\n\n")
  sendMail({ kind: `notice_${notice}`, to, subject, text }).catch((error) => {
    console.error("A security notice was not sent:", error)
  })
}
