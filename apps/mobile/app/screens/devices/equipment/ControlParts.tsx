import type { translationsFor } from "@/i18n"
import type { DeviceRecord, EquipmentControlsSession } from "@/services/devices/types"

export type EquipmentTranslations = ReturnType<typeof translationsFor>["equipment"]

export interface ControlProps {
  device: DeviceRecord
  session: EquipmentControlsSession
  t: EquipmentTranslations
  pending: boolean
  unavailable: boolean | undefined
  locked: boolean
  autoSaving: boolean
  autoSave: (action: () => Promise<void>, detail: string) => void
  save: (action: () => Promise<void>, detail?: string) => Promise<boolean>
}

/** Skip polling while a command or operation owns the machine, and while pushed status is fresh. */
export function shouldRefreshMachine(device: DeviceRecord, now: number) {
  if (device.state !== "ready" || device.commandPending) return false
  if (device.operation != null && device.operation !== "idle") return false
  return device.receivedAtMs == null || now - device.receivedAtMs >= 5000
}
