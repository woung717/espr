import { gattForModel, identifyManufacturer, normalizeUuid } from "@espr/blackmirror-ble"
import { GATT as HAPPYGO_GATT, identifyAdvertisement } from "@espr/happygo-ble"

import type { DeviceModel } from "@/services/devices/types"
import { MACHINE_MODELS, SCALE_MODELS } from "@/services/devices/types"

import type { BleEvent } from "../../../modules/device-session/NativeBle"

type DiscoveryEvent = Extract<BleEvent, { type: "discovery" }>

/** Decide which catalog models a scan result can represent, without writing session state. */
export function modelsForDiscovery(event: DiscoveryEvent): DeviceModel[] {
  const hint = identifyAdvertisement(event.name)
  if (hint?.family === "bootloader") return []
  const scale = event.manufacturer
    ? identifyManufacturer(Uint8Array.from(event.manufacturer))
    : undefined
  if (scale && SCALE_MODELS.includes(scale.model as (typeof SCALE_MODELS)[number]))
    return [scale.model as DeviceModel]
  if (hint?.family === "pcm") return [...MACHINE_MODELS]
  if (event.services.some((uuid) => normalizeUuid(uuid) === "0000181d-0000-1000-8000-00805f9b34fb"))
    return ["OLD_DOUBLE"]
  if (event.services.some((uuid) => normalizeUuid(uuid) === "0000fff0-0000-1000-8000-00805f9b34fb"))
    return /^TIMEMORE|Black.?Mirror/i.test(event.name)
      ? SCALE_MODELS.filter((model) => model !== "OLD_DOUBLE")
      : []
  return []
}

/** Machine transports all share the PCM GATT profile; only scales vary by model. */
export function gattForDevice(category: "machine" | "scale", model: DeviceModel) {
  return category === "scale" ? gattForModel(model as (typeof SCALE_MODELS)[number]) : HAPPYGO_GATT
}
