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
