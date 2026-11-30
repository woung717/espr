import type { DeviceRecord } from "@/services/devices/types"

import { restoreLastKnown, updateLastKnown } from "./lastKnownValues"

const settings = {
  kind: "temperatureSettings" as const,
  minWire: 100,
  maxWire: 200,
  presetWire: 140,
  raw: Uint8Array.of(1, 2),
}
const work = {
  kind: "workParameters" as const,
  pressure: { min: 0, max: 10, value: 8 },
  soaking: { min: 0, max: 5, value: 0 },
  standstill: { min: 0, max: 5, value: 1 },
  extended: false,
  raw: Uint8Array.of(3, 4),
}

describe("lastKnownValues", () => {
  test("keeps only display-relevant fields and ignores live measurement state", () => {
    const next = updateLastKnown({}, {
      id: "machine-1",
      name: "PCM",
      model: "PCM03",
      category: "machine",
      registered: true,
      state: "ready",
      temperature: 93,
      battery: 80,
      weightGrams: 25,
      flowGramsPerSecond: 2,
      timerSeconds: 12,
      machineState: 1,
      firmware: "1.0.6",
    } as Partial<DeviceRecord>)
    expect(next).toEqual({
      temperature: 93,
      battery: 80,
      machineState: 1,
      firmware: "1.0.6",
    })
    expect(next).not.toHaveProperty("weightGrams")
    expect(next).not.toHaveProperty("timerSeconds")
  })

  test("returns the previous object when the patch adds nothing new", () => {
    const previous = { temperature: 93 }
    expect(updateLastKnown(previous, { temperature: 93, battery: null })).toBe(previous)
    expect(updateLastKnown(previous, {})).toBe(previous)
  })

  test("strips driver raw buffers and clones nested settings", () => {
    const next = updateLastKnown({}, { temperatureSettings: settings, workParameters: work })
    expect(next.temperatureSettings?.raw).toHaveLength(0)
    expect(next.workParameters?.raw).toHaveLength(0)
    expect(next.workParameters).not.toBe(work)
    expect(next.temperatureSettings).not.toBe(settings)
    expect(next.temperatureSettings?.presetWire).toBe(140)
  })

  test("restoreLastKnown filters persisted values through the same allowlist", () => {
    expect(
      restoreLastKnown({
        firmware: "1.0.6",
        overloadRaw: 1,
        weightGrams: 50,
      } as never),
    ).toEqual({ firmware: "1.0.6", overloadRaw: 1 })
    expect(restoreLastKnown()).toEqual({})
  })
})
