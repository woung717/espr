import { nativeBle } from "./NativeBle"
import { EquipmentSession } from "../../app/services/devices/EquipmentSession"
import { storage } from "../../app/utils/storage"

export * from "./types"
export const deviceSession = nativeBle
  ? new EquipmentSession(nativeBle, {
      load: () => JSON.parse(storage.getString("espr.registeredDevices.v1") ?? "[]"),
      save: (records) => storage.set("espr.registeredDevices.v1", JSON.stringify(records)),
    })
  : null
