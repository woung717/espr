import type { EquipmentControlsProps } from "./equipmentControlsTypes"
import { MachineControls } from "./MachineControls"
import { ScaleControls } from "./ScaleControls"

/** Device-specific controls; machines and scales share no command surface. */
export function EquipmentControls(props: EquipmentControlsProps) {
  return props.device.category === "machine" ? (
    <MachineControls {...props} />
  ) : (
    <ScaleControls {...props} />
  )
}
