import type { MachinePreset } from "@/services/devices/types"

export type StoredMachinePreset = Omit<MachinePreset, "id" | "createdAt"> & {
  id?: string
  createdAt?: string
}

export function isStoredMachinePreset(value: unknown): value is StoredMachinePreset {
  if (!value || typeof value !== "object") return false
  const preset = value as Partial<StoredMachinePreset>
  const work = preset.parameters
  return (
    typeof preset.name === "string" &&
    !!preset.name.trim() &&
    typeof preset.wire === "number" &&
    Number.isInteger(preset.wire) &&
    preset.wire >= 0 &&
    preset.wire <= 255 &&
    (preset.unit === "celsius" || preset.unit === "fahrenheit") &&
    (preset.id === undefined || typeof preset.id === "string") &&
    (preset.createdAt === undefined || typeof preset.createdAt === "string") &&
    !!work &&
    [work.pressure, work.soaking, work.standstill].every(Number.isInteger) &&
    (work.extraction === undefined || Number.isInteger(work.extraction))
  )
}

export function isMachinePreset(value: unknown): value is MachinePreset {
  if (!isStoredMachinePreset(value)) return false
  return (
    typeof value.id === "string" &&
    !!value.id &&
    typeof value.createdAt === "string" &&
    Number.isFinite(Date.parse(value.createdAt))
  )
}
