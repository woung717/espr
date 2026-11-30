import type { DeviceRecord, EquipmentControlsSession } from "@/services/devices/types"

export interface EquipmentControlsProps {
  device: DeviceRecord
  session: EquipmentControlsSession
  korean: boolean
  locked: boolean
  settingsOpen: boolean
  temperatureOnly?: boolean
  settingsOnly?: boolean
  appointmentOpen: boolean
  presetsOpen?: boolean
  onClosePresets?: () => void
  onCloseSettings: () => void
  onCloseAppointment: () => void
  onToast?: (message: string) => void
}
