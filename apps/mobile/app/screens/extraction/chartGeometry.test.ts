import { chartAxes, chartHitTest, chartSamples, chartTime } from "./chartGeometry"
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

test("touch inspection anchors to the closest curve and includes both values at the same time", () => {
  const points = [
    { ...samples[0], elapsedMs: 0, weightGrams: 2, reportedFlow: 8 },
    { ...samples[0], elapsedMs: 1000, weightGrams: 4, reportedFlow: 6 },
  ]
  const axes = { durationMs: 1000, weightMax: 10, flowMax: 10 }
  for (const [kind, y] of [
    ["yield", 70],
    ["flow", 30],
  ] as const) {
    const focus = chartHitTest(points, axes, 100, 100, { x: 50, y }, { yield: true, flow: true })!
    expect(focus.kind).toBe(kind)
    expect(focus.elapsedMs).toBeCloseTo(500)
    expect(focus.weightGrams).toBeCloseTo(3)
    expect(focus.flowGramsPerSecond).toBeCloseTo(7)
  }
  expect(
    chartHitTest(points, axes, 100, 100, { x: 50, y: 70 }, { yield: false, flow: true })?.kind,
  ).toBe("flow")
  expect(
    chartHitTest(points, axes, 100, 100, { x: 50, y: 70 }, { yield: false, flow: false }),
  ).toBeUndefined()
  expect(
    chartHitTest(points, axes, 0, 100, { x: 50, y: 70 }, { yield: true, flow: true }),
  ).toBeUndefined()
})
