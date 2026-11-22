import { exampleExtraction } from "./exampleExtraction"
import { extractionTimeline, shouldRetainExtraction } from "./extractionTimeline"
import { chartTimeline } from "../../screens/extraction/chartGeometry"

test("heated shots wait at zero and exclude heating from both duration and plotted samples", () => {
  const record = exampleExtraction()
  record.summary.mode = "hotExtraction"
  record.summary.durationMs = 100000
  expect(extractionTimeline(record.summary)).toEqual({ originMs: null, durationMs: 0 })
  expect(chartTimeline(record.samples, null)).toEqual([])
  record.summary.flowStartedAtMs = 80000
  const points = [79900, 80000, 85000].map((elapsedMs) => ({ ...record.samples[0], elapsedMs }))
  const timeline = extractionTimeline(record.summary)
  expect(timeline).toEqual({ originMs: 80000, durationMs: 20000 })
  expect(chartTimeline(points, timeline.originMs).map((p) => p.elapsedMs)).toEqual([0, 5000])
  expect(points.map((p) => p.elapsedMs)).toEqual([79900, 80000, 85000])
  record.summary.extractionDurationMs = 19000
  expect(extractionTimeline(record.summary).durationMs).toBe(19000)
})

test("brew-only and imported records retain their original time coordinates", () => {
  const record = exampleExtraction()
  expect(extractionTimeline(record.summary)).toEqual({ originMs: 0, durationMs: 30000 })
  expect(chartTimeline(record.samples, 0)).toBe(record.samples)
  record.summary.mode = null
  expect(extractionTimeline(record.summary)).toEqual({ originMs: 0, durationMs: 30000 })
})

test("retention excludes errors and sub-five-second extraction without counting the settling tail", () => {
  const shot = {
    ...exampleExtraction().summary,
    timingSource: "brewCommand" as const,
    extractionStartedAtMs: 10000,
    stopElapsedMs: 14999,
    extractionDurationMs: 9000,
  }
  expect(shouldRetainExtraction(shot)).toBe(false)
  shot.stopElapsedMs = 15000
  expect(shouldRetainExtraction(shot)).toBe(true)
  expect(shouldRetainExtraction({ ...shot, phase: "fault" })).toBe(false)
  expect(shouldRetainExtraction({ ...shot, reason: "invalidSample" })).toBe(false)
  const unconfirmed = {
    ...shot,
    reason: "stopUnconfirmed" as const,
    stopConfirmed: false,
  }
  expect(shouldRetainExtraction(unconfirmed)).toBe(true)
  expect(shouldRetainExtraction({ ...unconfirmed, stopElapsedMs: 14999 })).toBe(false)
  const machineStopped = { ...shot, reason: "machineStopped" as const }
  expect(shouldRetainExtraction(machineStopped)).toBe(true)
  expect(shouldRetainExtraction({ ...machineStopped, stopConfirmed: false })).toBe(false)
  expect(
    shouldRetainExtraction({
      ...shot,
      timingSource: undefined,
      extractionStartedAtMs: undefined,
      mode: null,
      source: { app: "Blackmirror", name: "Imported", recordId: "1" },
      reason: undefined,
      stopConfirmed: false,
    }),
  ).toBe(true)
})

test.each(["hotExtraction", "onlyExtraction"] as const)(
  "new %s shots use their persisted start clock rather than outflow",
  (mode) => {
    const shot = {
      ...exampleExtraction().summary,
      mode,
      timingSource:
        mode === "hotExtraction" ? ("temperatureTarget" as const) : ("brewCommand" as const),
    }
    shot.flowStartedAtMs = 15000
    expect(extractionTimeline(shot)).toEqual({ originMs: null, durationMs: 0 })
    shot.extractionStartedAtMs = 20000
    shot.flowStartedAtMs = 25000
    expect(extractionTimeline(shot)).toEqual({ originMs: 20000, durationMs: 10000 })
  },
)

test("only explicitly saved failures bypass automatic history retention", () => {
  const shot = { ...exampleExtraction().summary, phase: "fault" as const, durationMs: 1000 }
  expect(shouldRetainExtraction(shot)).toBe(false)
  expect(shouldRetainExtraction({ ...shot, manuallySaved: true })).toBe(true)
  expect(shouldRetainExtraction({ ...shot, phase: "extracting", manuallySaved: true })).toBe(false)
})
