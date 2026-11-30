import { isDevelopmentApp } from "./devVariant"
import { EquipmentSession } from "./EquipmentSession"
import { nativeBle } from "../../../modules/device-session/NativeBle"
import { storage } from "../../utils/storage"
import { ExtractionStorage } from "../extraction/ExtractionStorage"

const extractionStore = new ExtractionStorage(storage)

/** App-wide device session; null when the native BLE module is unavailable. */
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

let recovered = false

/** Mark extractions interrupted by the previous process as faults, once per launch. */
export function initializeDeviceSession(
  store: Pick<ExtractionStorage, "recoverInterrupted"> = extractionStore,
) {
  if (recovered) return
  recovered = true
  try {
    store.recoverInterrupted()
  } catch {
    // A storage fault must not prevent manual device control.
  }
}
