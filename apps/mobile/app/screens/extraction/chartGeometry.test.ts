import { exampleExtraction } from "@/services/extraction/exampleExtraction"

import {
  chartAxes,
  chartFocusAt,
  chartSamples,
  chartTime,
  extractionResultFlow,
  sampleFlow,
  summaryFlow,
} from "./chartGeometry"
import reference from "../../../test/fixtures/extraction/reference-shot.json"

const samples = reference.samples.map(([elapsedMs, weightGrams, reportedFlow]) => ({
  elapsedMs,
  weightGrams,
  reportedFlow,
  controlFlow: null,
  predictedFinalGrams: null,
}))
test("reference data reproduces Blackmirror's 75 g / 10 g/s dual axes and 35-second labels", () => {
  expect(chartAxes(samples)).toEqual({ weightMax: 75, flowMax: 10, durationMs: 35300 })
  expect([0, 1, 2, 3, 4, 5].map((i) => chartTime((35300 * i) / 5))).toEqual([
    "00:00",
    "00:07",
    "00:14",
    "00:21",
    "00:28",
    "00:35",
  ])
  expect(chartSamples(samples)).toBe(samples)
})
test("long curves retain extrema and both endpoints when reduced for display", () => {
  const long = Array.from({ length: 2400 }, (_, i) => ({
    ...samples[0],
    elapsedMs: i * 100,
    reportedFlow: i % 100 === 17 ? 9 : 1,
  }))
  const reduced = chartSamples(long)
  expect(reduced.length).toBeLessThanOrEqual(602)
  expect(reduced[0]).toBe(long[0])
  expect(reduced.at(-1)).toBe(long.at(-1))
  expect(reduced.filter((s) => s.reportedFlow === 9)).toHaveLength(24)
})

test("touch inspection resolves both curves at the touched time", () => {
  const points = [
    { ...samples[0], elapsedMs: 0, weightGrams: 2, reportedFlow: 8 },
    { ...samples[0], elapsedMs: 1000, weightGrams: 4, reportedFlow: 6 },
  ]
  const axes = { durationMs: 1000, weightMax: 10, flowMax: 10 }
  const focus = chartFocusAt(points, axes, 100, 50, { yield: true, flow: true })!
  expect(focus.elapsedMs).toBeCloseTo(500)
  expect(focus.weightGrams).toBeCloseTo(3)
  expect(focus.flowGramsPerSecond).toBeCloseTo(7)
  expect(
    chartFocusAt(points, axes, 100, 50, { yield: false, flow: true })?.weightGrams,
  ).toBeCloseTo(3)
  expect(chartFocusAt(points, axes, 100, 50, { yield: false, flow: false })).toBeUndefined()
  expect(chartFocusAt(points, axes, 0, 50, { yield: true, flow: true })).toBeUndefined()
  expect(chartFocusAt(points, axes, 100, -20, { yield: true, flow: true })?.elapsedMs).toBe(0)
  expect(chartFocusAt(points, axes, 100, 140, { yield: true, flow: true })?.elapsedMs).toBe(1000)
})
test("touch inspection reports a missing flow instead of guessing one", () => {
  const points = [
    { ...samples[0], elapsedMs: 0, weightGrams: 2, reportedFlow: null, controlFlow: null },
    { ...samples[0], elapsedMs: 1000, weightGrams: 4, reportedFlow: null, controlFlow: null },
  ]
  const focus = chartFocusAt(points, { durationMs: 1000, weightMax: 10, flowMax: 10 }, 100, 50, {
    yield: true,
    flow: true,
  })!
  expect(focus.weightGrams).toBeCloseTo(3)
  expect(focus.flowGramsPerSecond).toBeNull()
})

test("canonical flow is preferred and legacy fallback applies only when the field is absent", () => {
  const legacy = {
    ...samples[0],
    elapsedMs: 0,
    weightGrams: 2,
    reportedFlow: 8,
    controlFlow: 4,
  }
  expect(sampleFlow(legacy)).toBe(8)
  expect(sampleFlow({ ...legacy, canonicalFlow: 0.2 })).toBe(0.2)
  expect(sampleFlow({ ...legacy, canonicalFlow: null })).toBeNull()
  const legacySummary = { ...exampleExtraction().summary, controlFlow: 4, reportedFlow: null }
  delete (legacySummary as { canonicalFlow?: number | null }).canonicalFlow
  expect(summaryFlow(legacySummary)).toBe(4)
  expect(summaryFlow({ ...legacySummary, canonicalFlow: 1.5 })).toBe(1.5)
  expect(summaryFlow({ ...legacySummary, canonicalFlow: null })).toBeNull()
  expect(extractionResultFlow(legacySummary, true, 7)).toBe(7)
  expect(extractionResultFlow({ ...legacySummary, canonicalFlow: null }, true, 7)).toBeNull()
  expect(extractionResultFlow({ ...legacySummary, canonicalFlow: 1.5 }, true, 7)).toBe(1.5)
  expect(extractionResultFlow({ ...legacySummary, canonicalFlow: 1.5 }, false, 7)).toBe(1.5)
})
