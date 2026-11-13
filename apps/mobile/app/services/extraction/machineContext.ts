import type { MachineExtractionContext } from "./types"
import type { DeviceRecord } from "../../../modules/device-session/types"

/** Preserve measured temperature, target readback and pressure code as distinct observations. */
export function machineExtractionContext(
  device:
    | Pick<DeviceRecord, "temperature" | "temperatureSettings" | "workParameters" | "receivedAtMs">
    | undefined,
  now: number,
): MachineExtractionContext {
  const finite = (value?: number | null) =>
    value != null && Number.isFinite(value) ? value : undefined
  const wire = finite(device?.temperatureSettings?.presetWire)
  return {
    targetTemperatureC: wire == null ? undefined : Math.round((wire - 32) / 1.8),
    temperatureC: finite(device?.temperature),
    pressureSetting: finite(device?.workParameters?.pressure.value),
    temperatureAgeMs:
      device?.receivedAtMs == null ? undefined : Math.max(0, now - device.receivedAtMs),
  }
}
