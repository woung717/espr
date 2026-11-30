import { SessionFailure } from "../SessionFailure"
import type {
  ExtractionRecord,
  ExtractionSample,
  ExtractionSummary,
  ModelRebuildResult,
} from "./types"

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

export function isExtractionSummary(value: unknown): value is ExtractionSummary {
  return (
    isObject(value) &&
    typeof value.id === "string" &&
    typeof value.phase === "string" &&
    typeof value.startedAt === "string"
  )
}

function isExtractionSample(value: unknown): value is ExtractionSample {
  return isObject(value) && typeof value.elapsedMs === "number"
}

export function isExtractionRecord(value: unknown): value is ExtractionRecord {
  return (
    isObject(value) &&
    isExtractionSummary(value.summary) &&
    Array.isArray(value.samples) &&
    value.samples.every(isExtractionSample)
  )
}

export function isExtractionSummaryList(value: unknown): value is ExtractionSummary[] {
  return Array.isArray(value) && value.every(isExtractionSummary)
}

export function isModelRebuildResult(value: unknown): value is ModelRebuildResult {
  return (
    isObject(value) &&
    typeof value.trainedShots === "number" &&
    typeof value.modelCount === "number" &&
    typeof value.excludedShots === "number"
  )
}

export interface NativeExtractionSnapshot {
  state?: ExtractionSummary
  samples?: ExtractionSample[]
}

export function isNativeExtractionSnapshot(value: unknown): value is NativeExtractionSnapshot {
  return (
    isObject(value) &&
    (value.state == null || isExtractionSummary(value.state)) &&
    (value.samples == null ||
      (Array.isArray(value.samples) && value.samples.every(isExtractionSample)))
  )
}

/** Parse a native JSON payload; malformed data becomes invalidData, never SyntaxError. */
export function parseNativeJson<T>(encoded: string, validate: (value: unknown) => value is T): T {
  let value: unknown
  try {
    value = JSON.parse(encoded)
  } catch {
    throw new SessionFailure("invalidData")
  }
  if (!validate(value)) throw new SessionFailure("invalidData")
  return value
}

/** Event callbacks must not throw; malformed snapshots return undefined. */
export function tryParseNativeJson<T>(
  encoded: string,
  validate: (value: unknown) => value is T,
): T | undefined {
  try {
    return parseNativeJson(encoded, validate)
  } catch {
    return undefined
  }
}
