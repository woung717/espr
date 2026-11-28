import type { DeviceRecord, LastKnownValues } from "../../../modules/device-session/types"

const keys = [
  "temperature",
  "battery",
  "charging",
  "full",
  "machineState",
  "machineError",
  "temperatureSettings",
  "workParameters",
  "automaticExtractionProfile",
  "appointment",
  "clockSyncedAt",
  "unit",
  "firmware",
  "hardware",
  "overloadRaw",
] as const satisfies readonly (keyof LastKnownValues)[]

/** Weight, elapsed time, running flags and connection health never enter the display cache. */
export function updateLastKnown(previous: LastKnownValues = {}, patch: Partial<DeviceRecord>) {
  const updates = Object.fromEntries(
    keys
      .filter((key) => patch[key] != null && patch[key] !== previous[key])
      .map((key) => [key, patch[key]]),
  )
  if (!Object.keys(updates).length) return previous
  const next: LastKnownValues = { ...previous, ...updates }
  if (next.temperatureSettings)
    next.temperatureSettings = { ...next.temperatureSettings, raw: new Uint8Array() }
  if (next.workParameters) next.workParameters = { ...next.workParameters, raw: new Uint8Array() }
  if (next.automaticExtractionProfile)
    next.automaticExtractionProfile = {
      ...next.automaticExtractionProfile,
      parameters: { ...next.automaticExtractionProfile.parameters },
    }
  return next
}

export function restoreLastKnown(values?: LastKnownValues): LastKnownValues {
  return updateLastKnown({}, values ?? {})
}
