import { DeviceRejectedError } from "@espr/blackmirror-ble"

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

/**
 * Native hosts and the Rust extraction core use a smaller vocabulary than the
 * app. Map it explicitly instead of collapsing every failure to a link error.
 */
const NATIVE_ERROR_ALIASES: Readonly<Record<string, SessionErrorCode>> = {
  invalidInput: "invalidSetting",
  invalidClock: "invalidSetting",
  invalidHandle: "deviceUnavailable",
  corePanic: "unexpected",
}

/** Driver classes carry only a name; keep protocol and validation failures out of connectionFailed. */
const DRIVER_ERROR_NAMES: Readonly<Record<string, SessionErrorCode>> = {
  DisconnectedError: "connectionFailed",
  ProtocolError: "invalidData",
  DeviceRejectedError: "invalidSetting",
  CommandTimeoutError: "timeout",
}

export class SessionFailure extends Error {
  constructor(readonly code: SessionErrorCode) {
    super(code)
    this.name = "SessionFailure"
  }
}
export function nativeErrorCode(value: unknown): SessionErrorCode {
  if (typeof value !== "string") return "unexpected"
  if (Object.prototype.hasOwnProperty.call(NATIVE_ERROR_ALIASES, value))
    return NATIVE_ERROR_ALIASES[value]!
  return (SESSION_ERROR_CODES as readonly string[]).includes(value)
    ? (value as SessionErrorCode)
    : "unexpected"
}
/** Convert stable codes, driver protocol reasons, and timeout types; never parse exception prose. */
export function sessionErrorCode(error: unknown): SessionErrorCode {
  if (error instanceof RangeError || error instanceof TypeError) return "invalidSetting"
  if (error instanceof SessionFailure) return error.code
  if (error instanceof DeviceRejectedError) return "invalidSetting"
  if (typeof error === "object" && error) {
    if ("reason" in error) return nativeErrorCode(error.reason)
    if ("code" in error) return nativeErrorCode(error.code)
    if ("name" in error && typeof error.name === "string") {
      const named = DRIVER_ERROR_NAMES[error.name]
      if (named) return named
    }
  }
  return "unexpected"
}
