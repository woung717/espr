import { createSyntheticExtraction, DEV_DEFAULT_PROFILE } from "./devSimulation"
import { exampleExtraction } from "./exampleExtraction"
import type { ExtractionConfig, ExtractionRecord } from "./types"

const config: ExtractionConfig = {
  machineId: "dev-machine",
  scaleId: "dev-simulation",
  machineModel: "PCM03SMAX",
  scaleModel: "BASIC3",
  mode: "onlyExtraction",
  doseGrams: 18,
  targetGrams: 36,
}

const machineContext = {
  targetTemperatureC: 93,
  temperatureC: 93,
  pressureSetting: 8,
  temperatureAgeMs: 0,
}

const model = exampleExtraction().summary.model
const example = exampleExtraction()
const history: ExtractionRecord[] = [
  {
    ...example,
    summary: {
      ...example.summary,
      id: "recorded-shot",
      isExample: false,
    },
  },
]

function seeded(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0x100000000
  }
}

function synthetic(seed: number, records: ExtractionRecord[] = history) {
  return createSyntheticExtraction({
    config,
    profile: DEV_DEFAULT_PROFILE,
    machineContext,
    machineId: config.machineId,
    machineModel: config.machineModel,
    scaleId: config.scaleId,
    scaleModel: config.scaleModel,
    model,
    modelKey: "dev",
    history: records,
    random: seeded(seed),
  })
}

test("synthetic yield is monotonic and ends at the recorded final weight", () => {
  for (let seed = 1; seed <= 20; seed += 1) {
    const record = synthetic(seed)
    expect(record.samples.length).toBeGreaterThan(100)
    expect(record.samples[0].weightGrams).toBe(0)
    for (let index = 1; index < record.samples.length; index += 1) {
      expect(record.samples[index].weightGrams).toBeGreaterThanOrEqual(
        record.samples[index - 1].weightGrams,
      )
    }
    const last = record.samples[record.samples.length - 1]
    expect(last.weightGrams).toBe(record.summary.finalGrams)
    expect(record.summary.finalGrams).toBeGreaterThanOrEqual(config.targetGrams - 5)
    expect(record.summary.finalGrams).toBeLessThanOrEqual(config.targetGrams + 5)
    expect(record.events.map((event) => event.type)).toEqual(["devSimulation"])
    expect(record.summary.stopFeatures).toBeUndefined()
  }
})

test("synthetic flow stays smooth instead of amplifying per-sample noise", () => {
  for (let seed = 1; seed <= 20; seed += 1) {
    const record = synthetic(seed)
    const flows = record.samples.map((sample) => sample.reportedFlow ?? 0)
    for (let index = 0; index < flows.length; index += 1) {
      expect(Number.isFinite(flows[index])).toBe(true)
      expect(flows[index]).toBeGreaterThanOrEqual(0)
      if (index) expect(Math.abs(flows[index] - flows[index - 1])).toBeLessThanOrEqual(0.21)
    }
    expect(record.samples.every((sample) => sample.controlFlow === sample.reportedFlow)).toBe(true)
  }
})

test("starts with a two-second idle lead-in before the flow ramps in", () => {
  for (let seed = 1; seed <= 5; seed += 1) {
    const record = synthetic(seed)
    const prep = record.samples.filter((sample) => sample.elapsedMs < 2000)
    expect(prep.length).toBeGreaterThanOrEqual(20)
    expect(prep.every((sample) => sample.weightGrams === 0)).toBe(true)
    expect(prep.every((sample) => (sample.reportedFlow ?? 0) === 0)).toBe(true)
    const firstPour = record.samples.find((sample) => sample.elapsedMs >= 2000)
    expect(firstPour?.reportedFlow ?? 0).toBeLessThanOrEqual(0.21)
    const early = record.samples.filter(
      (sample) => sample.elapsedMs >= 2000 && sample.elapsedMs < 3000,
    )
    const later = record.samples.filter((sample) => sample.elapsedMs >= 5000)
    expect(Math.max(...early.map((sample) => sample.reportedFlow ?? 0))).toBeLessThan(
      Math.max(...later.map((sample) => sample.reportedFlow ?? 0)),
    )
    expect(record.summary.durationMs).toBeGreaterThanOrEqual(12000)
    expect(record.summary.flowStartedAtMs).toBe(0)
  }
})

test("synthetic extraction falls back to the display example without usable history", () => {
  const record = synthetic(7, [])
  expect(record.samples.length).toBeGreaterThan(100)
  expect(record.samples[0].weightGrams).toBe(0)
  expect(record.samples[record.samples.length - 1].weightGrams).toBe(record.summary.finalGrams)
})
