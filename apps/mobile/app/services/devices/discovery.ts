import {
  gattForModel as blackMirrorGattForModel,
  identifyManufacturer,
  normalizeUuid,
} from "@espr/blackmirror-ble"
import {
  gattForModel as bookooGattForModel,
  identifyAdvertisement as identifyBookoo,
} from "@espr/bookoo-ble"
import {
  gattForModel as felicitaGattForModel,
  identifyAdvertisement as identifyFelicita,
} from "@espr/felicita-ble"
import { GATT as HAPPYGO_GATT, identifyAdvertisement } from "@espr/happygo-ble"

import {
  BLACKMIRROR_SCALE_MODELS,
  isBlackMirrorScaleModel,
  isBookooModel,
  isFelicitaModel,
} from "@/services/devices/deviceModels"
import type { DeviceModel } from "@/services/devices/types"
import { MACHINE_MODELS } from "@/services/devices/types"

import type { BleEvent } from "../../../modules/device-session/NativeBle"

type DiscoveryEvent = Extract<BleEvent, { type: "discovery" }>

/** Decide which catalog models a scan result can represent, without writing session state. */
export function modelsForDiscovery(event: DiscoveryEvent): DeviceModel[] {
  const bookoo = identifyBookoo(event.name, event.services)
  if (bookoo) return [bookoo.model]
  const felicita = identifyFelicita(event.name, event.services)
  if (felicita) return [...felicita.models]
  const hint = identifyAdvertisement(event.name)
  if (hint?.family === "bootloader") return []
  const scale = event.manufacturer
    ? identifyManufacturer(Uint8Array.from(event.manufacturer))
    : undefined
  if (scale && BLACKMIRROR_SCALE_MODELS.includes(scale.model)) return [scale.model as DeviceModel]
  if (hint?.family === "pcm") return [...MACHINE_MODELS]
  if (event.services.some((uuid) => normalizeUuid(uuid) === "0000181d-0000-1000-8000-00805f9b34fb"))
    return ["OLD_DOUBLE"]
  if (event.services.some((uuid) => normalizeUuid(uuid) === "0000fff0-0000-1000-8000-00805f9b34fb"))
    return /^TIMEMORE|Black.?Mirror/i.test(event.name)
      ? BLACKMIRROR_SCALE_MODELS.filter((model) => model !== "OLD_DOUBLE")
      : []
  return []
}

/** Machine transports all share the PCM GATT profile; scales select their family profile. */
export function gattForDevice(category: "machine" | "scale", model: DeviceModel) {
  if (category === "machine") return HAPPYGO_GATT
  if (isBookooModel(model)) return bookooGattForModel(model)
  if (isFelicitaModel(model)) return felicitaGattForModel(model)
  if (isBlackMirrorScaleModel(model)) return blackMirrorGattForModel(model)
  return blackMirrorGattForModel(model as (typeof BLACKMIRROR_SCALE_MODELS)[number])
}
