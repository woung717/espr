import type { ExtractionSummary } from "./types"

/** Display-only clock; raw control timestamps and model features retain the session origin. */
export function extractionTimeline(shot: ExtractionSummary) {
  const hasStartClock = shot.timingSource != null || shot.extractionStartedAtMs != null
  if (!hasStartClock && shot.mode !== "hotExtraction")
    return { originMs: 0, durationMs: shot.durationMs }
  const start = hasStartClock ? shot.extractionStartedAtMs : shot.flowStartedAtMs
  if (start == null || !Number.isFinite(start) || start < 0) {
    return { originMs: null, durationMs: 0 }
  }
  return {
    originMs: start,
    durationMs: Math.max(0, shot.extractionDurationMs ?? shot.durationMs - start),
  }
}

/** Legacy display guard; native persistence/retraining use the matching Rust policy. */
export function shouldRetainExtraction(shot: ExtractionSummary) {
  if (shot.manuallySaved && shot.phase === "fault") return true
  if (shot.phase !== "completed") return false
  if (
    !shot.source &&
    shot.reason !== "stopUnconfirmed" &&
    (!shot.stopConfirmed || !["target", "manual", "machineStopped"].includes(shot.reason ?? ""))
  )
    return false
  const duration =
    shot.extractionStartedAtMs != null && shot.stopElapsedMs != null
      ? shot.stopElapsedMs - shot.extractionStartedAtMs
      : shot.timingSource
        ? 0
        : extractionTimeline(shot).durationMs
  return Number.isFinite(duration) && duration >= 5000
}
