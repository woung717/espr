import type { DeviceRecord } from "@/services/devices/types"

import { profileFromCurrent, validatePresetParameters, workParametersFrom } from "./deviceProfile"

function machine(overrides: Partial<DeviceRecord> = {}): DeviceRecord {
  return {
    id: "machine-1",
    name: "PCM",
    model: "PCM03",
    category: "machine",
    registered: true,
    state: "ready",
    temperatureSettings: {
      kind: "temperatureSettings",
      minWire: 100,
      maxWire: 200,
      presetWire: 158,
      raw: new Uint8Array(),
    },
    workParameters: {
      kind: "workParameters",
      pressure: { min: 0, max: 10, value: 8 },
      soaking: { min: 0, max: 5, value: 1 },
      standstill: { min: 0, max: 5, value: 2 },
      extraction: { min: 200, max: 300, value: 210 },
      extended: true,
      raw: new Uint8Array(),
    },
    ...overrides,
  }
}

describe("deviceProfile", () => {
  test("workParametersFrom keeps the optional extraction setting", () => {
    expect(
      workParametersFrom({
        kind: "workParameters",
        pressure: { min: 0, max: 10, value: 8 },
        soaking: { min: 0, max: 5, value: 1 },
        standstill: { min: 0, max: 5, value: 2 },
        extended: false,
        raw: new Uint8Array(),
      }),
    ).toEqual({ pressure: 8, soaking: 1, standstill: 2 })
    expect(workParametersFrom(machine().workParameters!)).toEqual({
      pressure: 8,
      soaking: 1,
      standstill: 2,
      extraction: 210,
    })
  })

  test("profileFromCurrent uses the preset wire and falls back to celsius", () => {
    expect(profileFromCurrent(machine())).toEqual({
      wire: 158,
      unit: "celsius",
      parameters: { pressure: 8, soaking: 1, standstill: 2, extraction: 210 },
    })
    expect(profileFromCurrent(machine({ temperatureUnit: "fahrenheit" })).unit).toBe("fahrenheit")
  })

  test("profileFromCurrent requires fetched temperature and work settings", () => {
    expect(() => profileFromCurrent(machine({ temperatureSettings: null }))).toThrow(
      "deviceUnavailable",
    )
    expect(() => profileFromCurrent(machine({ workParameters: null }))).toThrow("deviceUnavailable")
  })

  test("validatePresetParameters accepts the full supported range", () => {
    expect(() =>
      validatePresetParameters(machine(), {
        pressure: 0,
        soaking: 5,
        standstill: 5,
        extraction: 300,
      }),
    ).not.toThrow()
  })

  test("validatePresetParameters rejects missing work, extraction mismatch and bad steps", () => {
    expect(() =>
      validatePresetParameters(machine({ workParameters: null }), {
        pressure: 1,
        soaking: 0,
        standstill: 0,
      }),
    ).toThrow("invalidSetting")
    expect(() =>
      validatePresetParameters(
        machine({ workParameters: { ...machine().workParameters!, extraction: undefined } }),
        {
          pressure: 8,
          soaking: 1,
          standstill: 2,
          extraction: 200,
        },
      ),
    ).toThrow("invalidSetting")
    expect(() =>
      validatePresetParameters(machine(), { pressure: 11, soaking: 1, standstill: 2 }),
    ).toThrow("invalidSetting")
    expect(() =>
      validatePresetParameters(machine(), { pressure: 8.5, soaking: 1, standstill: 2 }),
    ).toThrow("invalidSetting")
    expect(() =>
      validatePresetParameters(machine(), {
        pressure: 8,
        soaking: 1,
        standstill: 2,
        extraction: 215,
      }),
    ).toThrow("invalidSetting")
  })
})
