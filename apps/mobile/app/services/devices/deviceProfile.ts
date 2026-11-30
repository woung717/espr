import type { WorkParameters, WorkParameterSettings } from "@espr/happygo-ble"

import type { DeviceRecord } from "@/services/devices/types"

import type { ExtractionProfile } from "../extraction/types"
import { SessionFailure } from "../SessionFailure"

export function workParametersFrom(settings: WorkParameterSettings): WorkParameters {
  return {
    pressure: settings.pressure.value,
    soaking: settings.soaking.value,
    standstill: settings.standstill.value,
    ...(settings.extraction ? { extraction: settings.extraction.value } : {}),
  }
}

export function profileFromCurrent(device: DeviceRecord): ExtractionProfile {
  const bounds = device.temperatureSettings
  const work = device.workParameters
  if (!bounds || !work) throw new SessionFailure("deviceUnavailable")
  return {
    wire: bounds.presetWire,
    unit: device.temperatureUnit ?? "celsius",
    parameters: workParametersFrom(work),
  }
}

export function validatePresetParameters(device: DeviceRecord, parameters: WorkParameters) {
  const work = device.workParameters
  if (!work || (parameters.extraction !== undefined && !work.extraction))
    throw new SessionFailure("invalidSetting")
  const keys: (keyof WorkParameters)[] = ["pressure", "soaking", "standstill"]
  if (work.extraction) keys.push("extraction")
  for (const key of keys) {
    const value = parameters[key]
    const bounds = work[key]!
    if (
      value == null ||
      !Number.isInteger(value) ||
      value < bounds.min ||
      value > bounds.max ||
      (key === "extraction" && (value - bounds.min) % 10 !== 0)
    )
      throw new SessionFailure("invalidSetting")
  }
}
