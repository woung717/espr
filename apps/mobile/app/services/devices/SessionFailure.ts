export const SESSION_ERROR_CODES = [
  "operationActive",
  "stopUnconfirmed",
  "operationUnconfirmed",
  "invalidSetting",
  "unauthorized",
  "poweredOff",
  "unknown",
  "unsupported",
  "modelMismatch",
  "pairingFailed",
  "timeout",
  "invalidData",
  "unknownUnit",
  "gattUnavailable",
  "storageFailed",
  "scanFailed",
  "categoryBusy",
  "alreadyRegistered",
  "deviceUnavailable",
  "connectionFailed",
  "unexpected",
  "unsupportedModel",
] as const
export type SessionErrorCode = (typeof SESSION_ERROR_CODES)[number]

export class SessionFailure extends Error {
  constructor(readonly code: SessionErrorCode) {
    super(code)
    this.name = "SessionFailure"
  }
}
export function nativeErrorCode(value: unknown): SessionErrorCode {
  return typeof value === "string" && (SESSION_ERROR_CODES as readonly string[]).includes(value)
    ? (value as SessionErrorCode)
    : "connectionFailed"
}
/** Convert stable codes, driver protocol reasons, and timeout types; never parse exception prose. */
export function sessionErrorCode(error: unknown): SessionErrorCode {
  if (error instanceof RangeError || error instanceof TypeError) return "invalidSetting"
  if (error instanceof SessionFailure) return error.code
  if (typeof error === "object" && error) {
    if ("reason" in error) return nativeErrorCode(error.reason)
    if ("name" in error && error.name === "CommandTimeoutError") return "timeout"
    if ("code" in error) return nativeErrorCode(error.code)
  }
  return "connectionFailed"
}
