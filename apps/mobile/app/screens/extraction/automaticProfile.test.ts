import { DEV_DEFAULT_PROFILE } from "@/services/extraction/devSimulation"
import type { ExtractionProfile } from "@/services/extraction/types"

import { profileValues, resolveAutomaticProfile } from "./automaticProfile"

const celsius: ExtractionProfile = {
  wire: 140,
  unit: "celsius",
  parameters: { pressure: 8, soaking: 0, standstill: 1 },
}
const fahrenheit: ExtractionProfile = {
  name: "Hot",
  wire: 158,
  unit: "fahrenheit",
  parameters: { pressure: 9, soaking: 1, standstill: 2, extraction: 210 },
}

describe("automaticProfile", () => {
  test("profileValues exposes display units and keeps the raw extraction setting", () => {
    expect(profileValues(celsius)).toEqual({
      name: undefined,
      wire: 140,
      temperature: 60,
      unit: "celsius",
      pressure: 8,
      soaking: 0,
      standstill: 1,
      extraction: undefined,
    })
    expect(profileValues(fahrenheit)).toEqual({
      name: "Hot",
      wire: 158,
      temperature: 158,
      unit: "fahrenheit",
      pressure: 9,
      soaking: 1,
      standstill: 2,
      extraction: 210,
    })
  })

  test("local profile wins over stored, current and the dev fallback", () => {
    expect(
      resolveAutomaticProfile({
        localProfile: fahrenheit,
        storedProfile: celsius,
        currentProfile: celsius,
        devSimulation: true,
      }),
    ).toEqual({ activeProfile: fahrenheit, startProfile: fahrenheit })
  })

  test("stored profile wins over current settings in production", () => {
    expect(
      resolveAutomaticProfile({
        currentProfile: celsius,
        storedProfile: fahrenheit,
        devSimulation: false,
      }),
    ).toEqual({ activeProfile: fahrenheit, startProfile: fahrenheit })
    expect(resolveAutomaticProfile({ currentProfile: celsius, devSimulation: false })).toEqual({
      activeProfile: celsius,
      startProfile: undefined,
    })
  })

  test("dev mode can start from the example profile while production cannot", () => {
    expect(resolveAutomaticProfile({ devSimulation: true })).toEqual({
      activeProfile: DEV_DEFAULT_PROFILE,
      startProfile: DEV_DEFAULT_PROFILE,
    })
    expect(resolveAutomaticProfile({ devSimulation: false })).toEqual({
      activeProfile: undefined,
      startProfile: undefined,
    })
  })
})
