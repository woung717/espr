import { chartAxes, chartSamples, chartTime } from "./chartGeometry"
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
