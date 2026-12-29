import { z } from "zod"

export const Email = z.email("Enter a valid email address.")

export const newPassword = (minLength: number) =>
  z
    .string()
    .min(minLength, `Use at least ${minLength} characters.`)
    .max(128, "Use at most 128 characters.")

export const CurrentPassword = z.string().min(1, "Enter your password.")

export const AuthenticatorCode = z
  .string()
  .regex(/^\d{6}$/, "Enter the 6 digits from your app.")
