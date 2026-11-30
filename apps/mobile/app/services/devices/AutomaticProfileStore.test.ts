import type { DeviceRecord, MachinePreset } from "@/services/devices/types"
import type { ExtractionProfile } from "@/services/extraction/types"
import { SessionFailure } from "@/services/SessionFailure"

import { AutomaticProfileStore, type AutomaticProfileHost } from "./AutomaticProfileStore"

const preset: MachinePreset = {
  id: "preset-1",
  createdAt: "2026-11-30T07:00:00.000Z",
  name: "Morning",
  wire: 158,
  unit: "fahrenheit",
  parameters: { pressure: 8, soaking: 0, standstill: 1 },
}

function machine(overrides: Partial<DeviceRecord> = {}): DeviceRecord {
  return {
    id: "machine-1",
    name: "PCM",
    model: "PCM03",
    category: "machine",
    registered: true,
    state: "ready",
    operation: "idle",
    temperatureSettings: {
      kind: "temperatureSettings",
      minWire: 100,
      maxWire: 200,
      presetWire: 140,
      raw: new Uint8Array(),
    },
    workParameters: {
      kind: "workParameters",
      pressure: { min: 0, max: 10, value: 8 },
      soaking: { min: 0, max: 5, value: 0 },
      standstill: { min: 0, max: 5, value: 1 },
      extraction: { min: 200, max: 300, value: 200 },
      extended: true,
      raw: new Uint8Array(),
    },
    presets: [preset],
    ...overrides,
  }
}

function host(overrides: Partial<AutomaticProfileHost> = {}) {
  const saved: { id: string; profile: ExtractionProfile }[] = []
  const host: AutomaticProfileHost = {
    activeOperation: () => false,
    automaticActive: () => false,
    automaticRestoreActive: () => false,
    device: () => machine(),
    saveProfile: (id, profile) => saved.push({ id, profile }),
    ...overrides,
  }
  return { host, saved }
}

describe("AutomaticProfileStore", () => {
  test("select copies a machine preset into the automatic profile", () => {
    const { host: h, saved } = host()
    new AutomaticProfileStore(h).select("machine-1", "preset-1")
    expect(saved).toEqual([
      {
        id: "machine-1",
        profile: {
          presetId: "preset-1",
          name: "Morning",
          wire: 158,
          unit: "fahrenheit",
          parameters: { pressure: 8, soaking: 0, standstill: 1 },
        },
      },
    ])
  })

  test("select rejects missing presets and operations in flight", () => {
    const store = new AutomaticProfileStore(host().host)
    expect(() => store.select("machine-1", "missing")).toThrow(SessionFailure)
    const busy = new AutomaticProfileStore(host({ automaticActive: () => true }).host)
    expect(() => busy.select("machine-1", "preset-1")).toThrow("operationActive")
  })

  test("set validates the profile temperature and work parameters", () => {
    const { host: h, saved } = host()
    const store = new AutomaticProfileStore(h)
    store.set("machine-1", {
      wire: 158,
      unit: "fahrenheit",
      parameters: { pressure: 9, soaking: 1, standstill: 2, extraction: 220 },
    })
    expect(saved).toHaveLength(1)
    expect(saved[0].profile).toEqual({
      wire: 158,
      unit: "fahrenheit",
      parameters: { pressure: 9, soaking: 1, standstill: 2, extraction: 220 },
    })
    expect(() =>
      store.set("machine-1", {
        wire: 0,
        unit: "celsius",
        parameters: { pressure: 8, soaking: 0, standstill: 1 },
      }),
    ).toThrow("invalidSetting")
    expect(() =>
      store.set("machine-1", {
        wire: 158,
        unit: "fahrenheit",
        parameters: { pressure: 8, soaking: 0, standstill: 1, extraction: 205 },
      }),
    ).toThrow("invalidSetting")
  })

  test("set requires a registered machine with temperature and work bounds", () => {
    const store = new AutomaticProfileStore(
      host({ device: () => machine({ registered: false }) }).host,
    )
    expect(() =>
      store.set("machine-1", {
        wire: 158,
        unit: "fahrenheit",
        parameters: { pressure: 8, soaking: 0, standstill: 1 },
      }),
    ).toThrow("deviceUnavailable")
  })

  test("ensure captures the current machine recipe once", () => {
    const { host: h, saved } = host()
    new AutomaticProfileStore(h).ensure("machine-1")
    expect(saved).toEqual([
      {
        id: "machine-1",
        profile: {
          wire: 140,
          unit: "celsius",
          parameters: { pressure: 8, soaking: 0, standstill: 1, extraction: 200 },
        },
      },
    ])
  })

  test("ensure does nothing when a profile exists, the machine is busy or not ready", () => {
    const cases = [
      host({ device: () => machine({ automaticExtractionProfile: preset }) }).host,
      host({ device: () => machine({ state: "disconnected" }) }).host,
      host({ activeOperation: () => true }).host,
    ]
    for (const h of cases) {
      const saved: unknown[] = []
      h.saveProfile = (_id, profile) => saved.push(profile)
      new AutomaticProfileStore(h).ensure("machine-1")
      expect(saved).toEqual([])
    }
  })
})
