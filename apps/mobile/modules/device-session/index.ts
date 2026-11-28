import { nativeBle } from "./NativeBle"
import { isDevelopmentApp } from "../../app/services/devices/devVariant"
import { EquipmentSession } from "../../app/services/devices/EquipmentSession"
import { ExtractionStorage } from "../../app/services/extraction/ExtractionStorage"
import { storage } from "../../app/utils/storage"

export * from "./types"
const extractionStore = new ExtractionStorage(storage)
try {
  extractionStore.recoverInterrupted()
} catch {
  /* A storage fault must not prevent manual device control. */
}
export const deviceSession = nativeBle
  ? new EquipmentSession(
      nativeBle,
      {
        load: () => JSON.parse(storage.getString("espr.registeredDevices.v1") ?? "[]"),
        save: (records) => storage.set("espr.registeredDevices.v1", JSON.stringify(records)),
      },
      extractionStore,
      { devMode: isDevelopmentApp() },
    )
  : null
