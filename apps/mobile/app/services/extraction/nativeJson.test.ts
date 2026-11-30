import { SessionFailure } from "../SessionFailure"
import {
  isExtractionRecord,
  isExtractionSummary,
  isExtractionSummaryList,
  isModelRebuildResult,
  isNativeExtractionSnapshot,
  parseNativeJson,
  tryParseNativeJson,
} from "./nativeJson"

const summary = {
  id: "shot-1",
  phase: "completed",
  startedAt: "2026-11-30T07:00:00.000Z",
}

describe("native extraction JSON guards", () => {
  test("accepts well-formed summaries, records, model results and snapshots", () => {
    const record = {
      summary,
      samples: [{ elapsedMs: 0, weightGrams: 1 }],
      events: [],
      rawSamples: [],
      machineSamples: [],
    }
    expect(isExtractionSummary(summary)).toBe(true)
    expect(isExtractionSummaryList([summary, { ...summary, id: "shot-2" }])).toBe(true)
    expect(isExtractionRecord(record)).toBe(true)
    expect(isModelRebuildResult({ trainedShots: 4, modelCount: 1, excludedShots: 0 })).toBe(true)
    expect(isNativeExtractionSnapshot({ state: summary, samples: record.samples })).toBe(true)
    expect(isNativeExtractionSnapshot({})).toBe(true)
    expect(isNativeExtractionSnapshot({ samples: undefined })).toBe(true)
  })

  test("rejects incomplete summaries, samples and snapshots", () => {
    expect(isExtractionSummary({ id: "shot-1", phase: "completed" })).toBe(false)
    expect(isExtractionSummary(null)).toBe(false)
    expect(isExtractionSummaryList([summary, { id: 1 }])).toBe(false)
    expect(isExtractionRecord({ summary, samples: [{ weightGrams: 1 }] })).toBe(false)
    expect(isExtractionRecord({ samples: [] })).toBe(false)
    expect(isModelRebuildResult({ trainedShots: 4 })).toBe(false)
    expect(isNativeExtractionSnapshot({ state: { id: "shot-1" } })).toBe(false)
    expect(isNativeExtractionSnapshot({ samples: [{ weightGrams: 1 }] })).toBe(false)
  })

  test("malformed JSON becomes invalidData instead of a SyntaxError", () => {
    const failure = (() => {
      try {
        parseNativeJson("{not json", isExtractionSummary)
        return undefined
      } catch (error) {
        return error
      }
    })()
    expect(failure).toBeInstanceOf(SessionFailure)
    expect((failure as SessionFailure).code).toBe("invalidData")
  })

  test("shape failures throw invalidData and tryParse swallows both parse and shape errors", () => {
    expect(() => parseNativeJson(JSON.stringify({ id: "shot-1" }), isExtractionSummary)).toThrow(
      SessionFailure,
    )
    expect(tryParseNativeJson("{not json", isExtractionSummary)).toBeUndefined()
    expect(
      tryParseNativeJson(JSON.stringify({ id: "shot-1" }), isExtractionSummary),
    ).toBeUndefined()
    expect(tryParseNativeJson(JSON.stringify(summary), isExtractionSummary)).toEqual(summary)
  })
})
