import type { ExtractionRecord, ExtractionSample } from "./types"

/** Display-only synthetic shot. It is never persisted or supplied to model learning. */
export function exampleExtraction(): ExtractionRecord {
  const samples: ExtractionSample[] = []
  let previous = 0
  for (let elapsedMs = 0; elapsedMs <= 30000; elapsedMs += 100) {
    const seconds = elapsedMs / 1000
    const weightGrams =
      seconds < 1
        ? 0
        : seconds <= 17.4
          ? (seconds - 1) * 2
          : 32.8 + (3.2 * (1 - Math.exp(-Math.min(8, seconds - 17.4) / 1.6))) / (1 - Math.exp(-5))
    const flow = elapsedMs ? Math.max(0, (weightGrams - previous) * 10) : 0
    samples.push({
      elapsedMs,
      weightGrams,
      reportedFlow: flow,
      controlFlow: flow,
      canonicalFlow: flow,
      predictedFinalGrams: weightGrams + flow * 1.6,
    })
    previous = weightGrams
  }
  return {
    summary: {
      id: "example-extraction-v1",
      isExample: true,
      machineContext: {
        targetTemperatureC: 93,
        temperatureC: 93,
        pressureSetting: 7,
        temperatureAgeMs: 0,
      },
      startedAt: "2026-11-14T00:00:00.000Z",
      machineId: "example-machine",
      scaleId: "example-scale",
      machineModel: "PCM03SMAX",
      scaleModel: "BASIC3",
      doseGrams: 18,
      targetGrams: 36,
      mode: "onlyExtraction",
      phase: "completed",
      reason: "target",
      durationMs: 30000,
      weightGrams: 36,
      finalGrams: 36,
      errorGrams: 0,
      controlFlow: 0,
      canonicalFlow: 0,
      canonicalFlowMean: 0,
      predictedFinalGrams: 36,
      stopConfirmed: true,
      stopElapsedMs: 17400,
      stopWeightGrams: 32.8,
      stopFlow: 2,
      stopCanonicalFlow: 2,
      // Display-only metadata; never construct or train a prediction model in JS.
      model: { version: 10, coefficients: [], covariance: [], learnedShots: 0 },
      modelKey: "example-only",
      learningApplied: false,
      sampleCount: samples.length,
    },
    samples,
    rawSamples: [],
    machineSamples: [],
    events: [{ elapsedMs: 0, type: "syntheticDisplayExample" }],
  }
}
