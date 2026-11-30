import { isMachinePreset, isStoredMachinePreset } from "./machinePresets"

const valid = {
  id: "preset-1",
  createdAt: "2026-11-30T07:00:00.000Z",
  name: "Morning",
  wire: 158,
  unit: "fahrenheit",
  parameters: { pressure: 8, soaking: 0, standstill: 1 },
}

describe("machinePresets", () => {
  test("accepts complete presets with integer wire and work values", () => {
    expect(isStoredMachinePreset(valid)).toBe(true)
    expect(isMachinePreset(valid)).toBe(true)
    expect(isStoredMachinePreset({ ...valid, id: undefined, createdAt: undefined })).toBe(true)
  })

  test("rejects empty names, non-byte wire values and unsupported units", () => {
    expect(isStoredMachinePreset({ ...valid, name: "  " })).toBe(false)
    expect(isStoredMachinePreset({ ...valid, wire: 256 })).toBe(false)
    expect(isStoredMachinePreset({ ...valid, wire: 1.5 })).toBe(false)
    expect(isStoredMachinePreset({ ...valid, unit: "kelvin" })).toBe(false)
  })

  test("requires every stored work parameter to be an integer", () => {
    expect(
      isStoredMachinePreset({
        ...valid,
        parameters: { ...valid.parameters, pressure: 8.5 },
      }),
    ).toBe(false)
    expect(
      isStoredMachinePreset({
        ...valid,
        parameters: { ...valid.parameters, extraction: 200 },
      }),
    ).toBe(true)
    expect(
      isStoredMachinePreset({
        ...valid,
        parameters: { ...valid.parameters, extraction: 200.5 },
      }),
    ).toBe(false)
  })

  test("runtime presets additionally need an id and a parseable creation time", () => {
    expect(isMachinePreset({ ...valid, id: "" })).toBe(false)
    expect(isMachinePreset({ ...valid, createdAt: "not-a-date" })).toBe(false)
    expect(isMachinePreset({ ...valid, createdAt: undefined })).toBe(false)
  })
})
