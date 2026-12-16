import { gattForModel } from "@espr/blackmirror-ble"
import { GATT as BOOKOO_GATT, identifyAdvertisement as identifyBookoo } from "@espr/bookoo-ble"
import {
  GATT as FELICITA_GATT,
  identifyAdvertisement as identifyFelicita,
} from "@espr/felicita-ble"
import { GATT as HAPPYGO_GATT, MODEL_IDS } from "@espr/happygo-ble"

import { gattForDevice, modelsForDiscovery } from "./discovery"
import type { BleEvent } from "../../../modules/device-session/NativeBle"

type Discovery = Extract<BleEvent, { type: "discovery" }>

function discovery(overrides: Partial<Discovery> = {}): Discovery {
  return {
    type: "discovery",
    id: "scan-1",
    name: "device",
    rssi: -40,
    services: [],
    ...overrides,
  }
}

describe("discovery", () => {
  test("bootloader advertisements need pairing before a model can be chosen", () => {
    expect(modelsForDiscovery(discovery({ name: "BL_PCM03" }))).toEqual([])
  })

  test("manufacturer data identifies a single modern scale", () => {
    expect(modelsForDiscovery(discovery({ manufacturer: [1, 2, 8], name: "TIMEMORE" }))).toEqual([
      "BASIC3",
    ])
  })

  test("PCM advertisements can match any HappyGo machine", () => {
    expect(modelsForDiscovery(discovery({ name: "Hi-t-12345" }))).toEqual([...MODEL_IDS])
  })

  test("legacy and 2025 service UUIDs select the right scale families", () => {
    expect(
      modelsForDiscovery(
        discovery({
          name: "TES08",
          services: ["0000181d-0000-1000-8000-00805f9b34fb"],
        }),
      ),
    ).toEqual(["OLD_DOUBLE"])
    expect(
      modelsForDiscovery(
        discovery({
          name: "TIMEMORE Black Mirror",
          services: ["0000fff0-0000-1000-8000-00805f9b34fb"],
        }),
      ),
    ).toEqual(["DOT", "BASIC3", "ESPRO"])
    expect(
      modelsForDiscovery(
        discovery({
          name: "unknown",
          services: ["0000fff0-0000-1000-8000-00805f9b34fb"],
        }),
      ),
    ).toEqual([])
  })

  test("unrelated advertisements do not produce candidates", () => {
    expect(modelsForDiscovery(discovery({ name: "keyboard" }))).toEqual([])
  })

  test("BOOKOO advertised names select Ultra or Mini without claiming 0x0FFE alone", () => {
    expect(
      modelsForDiscovery(
        discovery({
          name: "BOOKOO_SC U 715097",
          services: ["00000ffe-0000-1000-8000-00805f9b34fb"],
        }),
      ),
    ).toEqual(["BOOKOO_THEMIS_ULTRA"])
    expect(modelsForDiscovery(discovery({ name: "BOOKOO_SC_U_123", services: [] }))).toEqual([
      "BOOKOO_THEMIS_ULTRA",
    ])
    expect(modelsForDiscovery(discovery({ name: "BOOKOO_SC 1A2B", services: [] }))).toEqual([
      "BOOKOO_THEMIS_MINI",
    ])
    expect(
      modelsForDiscovery(
        discovery({
          name: "unknown",
          services: ["00000ffe-0000-1000-8000-00805f9b34fb"],
        }),
      ),
    ).toEqual([])
    expect(identifyBookoo("BOOKOO_SC U", [])).toBeUndefined()
  })

  test("Felicita name yields all compatible models while generic FFE0 alone yields none", () => {
    expect(modelsForDiscovery(discovery({ name: "FELICITA", services: [] }))).toEqual([
      "FELICITA_ARC",
      "FELICITA_PARALLEL",
      "FELICITA_INCLINE",
    ])
    expect(
      modelsForDiscovery(
        discovery({
          name: "unknown",
          services: ["0000ffe0-0000-1000-8000-00805f9b34fb"],
        }),
      ),
    ).toEqual([])
    expect(identifyFelicita("unknown", ["ffe0"])).toBeUndefined()
  })

  test("machines share the HappyGo GATT while scales use their family profile", () => {
    expect(gattForDevice("machine", "PCM03SMAX")).toEqual(HAPPYGO_GATT)
    expect(gattForDevice("scale", "DOT")).toEqual(gattForModel("DOT"))
    expect(gattForDevice("scale", "ESPRO")).toEqual(gattForModel("ESPRO"))
    expect(gattForDevice("scale", "BOOKOO_THEMIS_ULTRA")).toEqual(BOOKOO_GATT)
    expect(gattForDevice("scale", "BOOKOO_THEMIS_MINI")).toEqual(BOOKOO_GATT)
    expect(gattForDevice("scale", "FELICITA_ARC")).toEqual(FELICITA_GATT)
    expect(gattForDevice("scale", "FELICITA_PARALLEL")).toEqual(FELICITA_GATT)
    expect(gattForDevice("scale", "FELICITA_INCLINE")).toEqual(FELICITA_GATT)
  })
})
