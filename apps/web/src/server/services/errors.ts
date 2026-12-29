import type { ErrorCode } from "@agentbag/contract"

/** `conflict`: the bag moved on. Only the website asks for that, not the API. */
export type ServiceErrorCode = ErrorCode | "conflict"

/** A failure the caller should hear about, named by the contract. */
export class ServiceError extends Error {
  readonly code: ServiceErrorCode
  readonly details?: unknown

  constructor(code: ServiceErrorCode, message: string, details?: unknown) {
    super(message)
    this.name = "ServiceError"
    this.code = code
    this.details = details
  }
}
