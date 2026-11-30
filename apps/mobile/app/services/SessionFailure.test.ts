import { DeviceRejectedError } from "@espr/blackmirror-ble"

import { SessionFailure, nativeErrorCode, sessionErrorCode } from "./SessionFailure"

describe("SessionFailure", () => {
  it("keeps known native codes and maps native host aliases", () => {
    expect(nativeErrorCode("storageFailed")).toBe("storageFailed")
    expect(nativeErrorCode("invalidInput")).toBe("invalidSetting")
    expect(nativeErrorCode("invalidClock")).toBe("invalidSetting")
    expect(nativeErrorCode("invalidHandle")).toBe("deviceUnavailable")
    expect(nativeErrorCode("corePanic")).toBe("unexpected")
    expect(nativeErrorCode("not-a-code")).toBe("unexpected")
    expect(nativeErrorCode(404)).toBe("unexpected")
  })

  it("maps driver and validation failures to stable session codes", () => {
    expect(sessionErrorCode(new SessionFailure("operationActive"))).toBe("operationActive")
    expect(sessionErrorCode(new RangeError("bad range"))).toBe("invalidSetting")
    expect(sessionErrorCode(new TypeError("bad type"))).toBe("invalidSetting")
    expect(sessionErrorCode(new DeviceRejectedError(7))).toBe("invalidSetting")
    expect(sessionErrorCode({ name: "CommandTimeoutError" })).toBe("timeout")
    expect(sessionErrorCode({ reason: "modelMismatch" })).toBe("modelMismatch")
    expect(sessionErrorCode({ name: "DisconnectedError" })).toBe("connectionFailed")
    expect(sessionErrorCode({ name: "ProtocolError" })).toBe("invalidData")
    expect(sessionErrorCode(new Error("unknown"))).toBe("unexpected")
  })
})
