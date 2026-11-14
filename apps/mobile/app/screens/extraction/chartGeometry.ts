import type { ExtractionSample } from "@/services/extraction/types"

/** Blackmirror reserves a fifth interval above its four numbered weight/speed ticks. */
export function chartAxes(samples: ExtractionSample[]) {
  const weight = Math.max(0, ...samples.map((s) => s.weightGrams))
  const flow = Math.max(0, ...samples.map((s) => s.reportedFlow ?? s.controlFlow ?? 0))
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
  kind: CurveKind
  elapsedMs: number
  weightGrams: number
  flowGramsPerSecond: number | null
}
/** Project a touch onto the nearest visible rendered segment, using screen-space distances. */
export function chartHitTest(
  samples: ExtractionSample[],
  axes: ReturnType<typeof chartAxes>,
  width: number,
  height: number,
  touch: { x: number; y: number },
  visible: { yield: boolean; flow: boolean },
): ChartFocus | undefined {
  if (width <= 0 || height <= 0 || !Number.isFinite(touch.x) || !Number.isFinite(touch.y)) return
  let closest: ChartFocus | undefined
  let distance = Infinity
  const flow = (p: ExtractionSample) => p.reportedFlow ?? p.controlFlow
  for (const kind of ["yield", "flow"] as const) {
    if (!visible[kind]) continue
    const position = (p: ExtractionSample) => ({
      x: (p.elapsedMs / axes.durationMs) * width,
      y:
        height *
        (1 -
          Math.max(0, kind === "yield" ? p.weightGrams : (flow(p) ?? 0)) /
            (kind === "yield" ? axes.weightMax : axes.flowMax)),
    })
    for (let i = 0; i < samples.length; i++) {
      const a = samples[Math.max(0, i - 1)],
        b = samples[i]
      const p = position(a),
        q = position(b)
      const dx = q.x - p.x,
        dy = q.y - p.y
      const lengthSquared = dx * dx + dy * dy
      const fraction = lengthSquared
        ? Math.max(0, Math.min(1, ((touch.x - p.x) * dx + (touch.y - p.y) * dy) / lengthSquared))
        : 0
      const candidate = Math.hypot(touch.x - p.x - fraction * dx, touch.y - p.y - fraction * dy)
      if (candidate < distance) {
        distance = candidate
        const af = flow(a),
          bf = flow(b)
        closest = {
          kind,
          elapsedMs: a.elapsedMs + fraction * (b.elapsedMs - a.elapsedMs),
          weightGrams: a.weightGrams + fraction * (b.weightGrams - a.weightGrams),
          flowGramsPerSecond: af == null || bf == null ? null : af + fraction * (bf - af),
        }
      }
    }
  }
  return closest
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
      const flow = (n: number) => samples[n].reportedFlow ?? samples[n].controlFlow ?? 0
      if (flow(j) < flow(low)) low = j
      if (flow(j) > flow(high)) high = j
    }
    indices.add(low)
    indices.add(high)
  }
  return [...indices].sort((a, b) => a - b).map((i) => samples[i])
}
