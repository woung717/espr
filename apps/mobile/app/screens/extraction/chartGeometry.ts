import type { ExtractionSample, ExtractionSummary } from "@/services/extraction/types"

/** Prefer canonical flow for schema-10 records; historical records keep the legacy fallback. */
export function sampleFlow(sample: ExtractionSample): number | null {
  return sample.canonicalFlow !== undefined
    ? sample.canonicalFlow
    : (sample.reportedFlow ?? sample.controlFlow)
}
export function summaryFlow(summary: ExtractionSummary): number | null | undefined {
  return summary.canonicalFlow !== undefined ? summary.canonicalFlow : summary.controlFlow
}
/** Live/result flow source: new records always use canonical flow, old live records keep legacy fallback. */
export function extractionResultFlow(
  summary: ExtractionSummary | undefined,
  active: boolean,
  scaleFlow?: number | null,
): number | null | undefined {
  if (!summary) return undefined
  if (active && summary.canonicalFlow === undefined) return scaleFlow ?? summary.controlFlow
  return summaryFlow(summary)
}

/** Blackmirror reserves a fifth interval above its four numbered weight/speed ticks. */
export function chartAxes(samples: ExtractionSample[]) {
  const weight = Math.max(0, ...samples.map((s) => s.weightGrams))
  const flow = Math.max(0, ...samples.map((s) => sampleFlow(s) ?? 0))
  const weightBase = Math.max(20, Math.ceil(weight / 0.85 / 20) * 20)
  const flowBase = Math.max(8, Math.ceil(flow / 0.85 / 4) * 4)
  return {
    weightMax: weightBase * 1.25,
    flowMax: flowBase * 1.25,
    durationMs: Math.max(25000, samples.at(-1)?.elapsedMs ?? 0),
  }
}
export function chartTime(ms: number) {
  const seconds = Math.floor(ms / 1000)
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`
}
/** Shift display coordinates without modifying recorded samples or their control features. */
export function chartTimeline(samples: ExtractionSample[], originMs: number | null) {
  if (originMs == null) return []
  if (originMs === 0) return samples
  return samples
    .filter((point) => point.elapsedMs >= originMs)
    .map((point) => ({
      ...point,
      elapsedMs: point.elapsedMs - originMs,
    }))
}
export type CurveKind = "yield" | "flow"
export interface ChartFocus {
  elapsedMs: number
  weightGrams: number
  flowGramsPerSecond: number | null
}
/** Project a horizontal touch position onto every visible curve at the same elapsed time. */
export function chartFocusAt(
  samples: ExtractionSample[],
  axes: ReturnType<typeof chartAxes>,
  width: number,
  x: number,
  visible: { yield: boolean; flow: boolean },
): ChartFocus | undefined {
  if (width <= 0 || !Number.isFinite(x) || !samples.length || axes.durationMs <= 0) return
  if (!visible.yield && !visible.flow) return
  const first = samples[0]
  const last = samples.at(-1)!
  const elapsedMs = Math.max(
    first.elapsedMs,
    Math.min(last.elapsedMs, (Math.max(0, Math.min(width, x)) / width) * axes.durationMs),
  )
  let index = 1
  while (index < samples.length && samples[index].elapsedMs < elapsedMs) index++
  const before = samples[Math.max(0, index - 1)]
  const after = samples[Math.min(samples.length - 1, index)]
  const span = after.elapsedMs - before.elapsedMs
  const fraction = span > 0 ? Math.max(0, Math.min(1, (elapsedMs - before.elapsedMs) / span)) : 0
  const beforeFlow = sampleFlow(before)
  const afterFlow = sampleFlow(after)
  return {
    elapsedMs,
    weightGrams: before.weightGrams + fraction * (after.weightGrams - before.weightGrams),
    flowGramsPerSecond:
      beforeFlow == null && afterFlow == null
        ? null
        : (beforeFlow ?? 0) + fraction * ((afterFlow ?? 0) - (beforeFlow ?? 0)),
  }
}
/** Retain flow peaks when reducing long curves; raw stored measurements are never reduced. */
export function chartSamples(samples: ExtractionSample[], limit = 600): ExtractionSample[] {
  if (samples.length <= limit) return samples
  const step = Math.ceil(samples.length / (limit / 2))
  const indices = new Set([0, samples.length - 1])
  for (let i = 0; i < samples.length; i += step) {
    let low = i,
      high = i
    for (let j = i; j < Math.min(i + step, samples.length); j++) {
      const flow = (n: number) => sampleFlow(samples[n]) ?? 0
      if (flow(j) < flow(low)) low = j
      if (flow(j) > flow(high)) high = j
    }
    indices.add(low)
    indices.add(high)
  }
  return [...indices].sort((a, b) => a - b).map((i) => samples[i])
}
