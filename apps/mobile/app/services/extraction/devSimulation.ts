import { exampleExtraction } from "./exampleExtraction"
import type {
  ExtractionConfig,
  ExtractionProfile,
  ExtractionRecord,
  ExtractionSample,
  MachineExtractionContext,
  PreinfusionSettings,
  PredictionModel,
} from "./types"

const SAMPLE_MS = 100
/** Dev-only idle lead-in shown before the replayed pour begins. */
const PREP_MS = 2000
/** Length of the eased flow ramp after the idle lead-in. */
const RAMP_MS = 1200
/** Centered smoothing window for the synthetic flow curve, in samples. */
const FLOW_WINDOW = 21
/** Maximum change between consecutive synthetic flow samples, in g/s. */
const FLOW_MAX_STEP = 0.2

/** Stable dev-only starting profile when no machine or saved profile is available. */
export const DEV_DEFAULT_PROFILE: ExtractionProfile = {
  wire: 199,
  unit: "celsius",
  parameters: { pressure: 8, soaking: 0, standstill: 0, extraction: 200 },
}

export interface SyntheticExtractionInput {
  config: ExtractionConfig
  profile: ExtractionProfile
  machineContext: MachineExtractionContext
  preinfusion?: PreinfusionSettings
  machineId: string
  machineModel: string
  scaleId: string
  scaleModel: string
  machineFirmware?: string | null
  scaleFirmware?: string | null
  model: PredictionModel
  modelKey: string
  history: ExtractionRecord[]
  random?: () => number
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

function finite(value: number | null | undefined): number | undefined {
  return value != null && Number.isFinite(value) ? value : undefined
}

function weightAt(samples: ExtractionSample[], elapsedMs: number) {
  if (!samples.length) return 0
  if (elapsedMs <= samples[0].elapsedMs) return samples[0].weightGrams
  for (let index = 1; index < samples.length; index += 1) {
    const previous = samples[index - 1]
    const current = samples[index]
    if (current.elapsedMs >= elapsedMs) {
      const span = current.elapsedMs - previous.elapsedMs
      if (span <= 0) return current.weightGrams
      const progress = (elapsedMs - previous.elapsedMs) / span
      return previous.weightGrams + (current.weightGrams - previous.weightGrams) * progress
    }
  }
  return samples[samples.length - 1].weightGrams
}

function historicalError(records: ExtractionRecord[]) {
  return records.flatMap((record) => {
    const final = finite(record.summary.finalGrams)
    const target = finite(record.summary.targetGrams)
    return final != null && target != null && target > 0 ? [final - target] : []
  })
}

/**
 * Dev-only replay source. It resamples a real recorded curve and applies random time,
 * yield and flow variation from the current history distribution. The output deliberately
 * has no stop feature vector, so it cannot enter automatic model learning.
 */
export function createSyntheticExtraction(input: SyntheticExtractionInput): ExtractionRecord {
  const random = input.random ?? Math.random
  const fallback = exampleExtraction()
  const usable = input.history.filter((record) => {
    if (
      record.summary.isExample ||
      record.samples.length < 5 ||
      record.events.some((event) => event.type === "devSimulation")
    )
      return false
    const final = finite(record.summary.finalGrams) ?? weightAt(record.samples, Infinity)
    return final != null && final > 0
  })
  const base = usable.length ? usable[Math.floor(random() * usable.length)] : fallback
  const baseSamples = base.samples.length ? base.samples : fallback.samples
  const baseFinal = Math.max(
    0.1,
    finite(base.summary.finalGrams) ??
      finite(baseSamples[baseSamples.length - 1]?.weightGrams) ??
      input.config.targetGrams,
  )
  // Replay only the active part of the source curve. Saved records can start with a
  // long idle stretch (aborted pre-infusion, stale connection); replaying it verbatim
  // would produce a shot that does nothing for twenty seconds and then suddenly pours.
  const flowStartIndex = baseSamples.findIndex((sample) => sample.weightGrams >= 0.5)
  const activeStartIndex = flowStartIndex > 0 ? Math.max(0, flowStartIndex - 10) : 0
  const activeSamples = baseSamples.slice(activeStartIndex)
  const activeStartMs = activeSamples[0]?.elapsedMs ?? 0
  const activeEndMs = activeSamples[activeSamples.length - 1]?.elapsedMs ?? 0
  let flowEndMs = activeEndMs
  for (let index = activeSamples.length - 1; index > 0; index -= 1) {
    if (activeSamples[index].weightGrams - activeSamples[index - 1].weightGrams >= 0.1) {
      flowEndMs = activeSamples[index].elapsedMs
      break
    }
  }
  const storedStopMs = finite(base.summary.stopElapsedMs)
  const stopMs =
    storedStopMs != null && storedStopMs >= activeStartMs && storedStopMs <= activeEndMs
      ? storedStopMs
      : flowEndMs
  // Keep a short drip tail after the stop; discard any long settled plateau.
  const windowEndMs = Math.min(activeEndMs, stopMs + 2500)
  const windowEndIndex = activeSamples.findIndex((sample) => sample.elapsedMs >= windowEndMs)
  const windowSamples =
    windowEndIndex > 0 ? activeSamples.slice(0, windowEndIndex + 1) : activeSamples
  const windowStartMs = windowSamples[0]?.elapsedMs ?? 0
  const baseDuration = Math.max(1000, windowEndMs - windowStartMs)
  const baseStartWeight = windowSamples[0]?.weightGrams ?? 0
  const baseSpan = Math.max(
    0.1,
    (windowSamples[windowSamples.length - 1]?.weightGrams ?? baseFinal) - baseStartWeight,
  )
  const errors = historicalError(usable)
  const meanError = errors.length
    ? errors.reduce((sum, value) => sum + value, 0) / errors.length
    : 0
  const deviation = errors.length
    ? Math.sqrt(errors.reduce((sum, value) => sum + (value - meanError) ** 2, 0) / errors.length)
    : 1.5
  const target = input.config.targetGrams
  const error = clamp(meanError + (random() * 2 - 1) * Math.max(1, deviation), -5, 5)
  const final = Math.max(0.1, Math.round((target + error) * 10) / 10)
  const baseTarget = finite(base.summary.targetGrams) ?? target
  const pourDuration = clamp(
    baseDuration * Math.sqrt(target / Math.max(1, baseTarget)) * (0.9 + random() * 0.2),
    10000,
    40000,
  )
  const duration = PREP_MS + pourDuration
  // Shape variation is chosen once per shot. Per-sample random warping would make the
  // derivative (flow) jump wildly even though the weight curve itself looked smooth.
  const warp = 0.94 + random() * 0.12
  const wobbleAmplitude = 0.004 + random() * 0.012
  const wobbleCycles = 0.7 + random() * 1.3
  const wobblePhase = random() * Math.PI * 2
  const wobble = (progress: number) =>
    1 + wobbleAmplitude * Math.sin(progress * wobbleCycles * Math.PI * 2 + wobblePhase)
  const endShape = Math.max(0.5, wobble(1))
  const rampFraction = clamp(RAMP_MS / pourDuration, 0.04, 0.5)
  const ramp = (progress: number) => {
    const value = clamp(progress / rampFraction, 0, 1)
    return value * value * (3 - 2 * value)
  }
  const shape = (progress: number) => {
    const weight = weightAt(windowSamples, windowStartMs + progress * baseDuration)
    const normalized = clamp((weight - baseStartWeight) / baseSpan, 0, 1)
    return clamp((normalized ** warp * wobble(progress)) / endShape, 0, 1)
  }
  const prepSamples = Math.ceil(PREP_MS / SAMPLE_MS)
  const weights: number[] = []
  let previous = 0
  for (let elapsedMs = 0; elapsedMs <= duration; elapsedMs += SAMPLE_MS) {
    let weight = 0
    if (elapsedMs >= PREP_MS) {
      const progress = Math.min(1, (elapsedMs - PREP_MS) / pourDuration)
      weight = shape(progress) * ramp(progress) * final
    }
    const rounded = Math.max(previous, Math.round(weight * 10) / 10)
    weights.push(rounded)
    previous = rounded
  }
  weights[weights.length - 1] = final
  const rawFlow = weights.map((weight, index) =>
    index ? Math.max(0, (weight - weights[index - 1]) / (SAMPLE_MS / 1000)) : 0,
  )
  const smoothedFlow = rawFlow.map((_, index) => {
    const start = Math.max(0, index - Math.floor(FLOW_WINDOW / 2))
    const end = Math.min(rawFlow.length, index + Math.ceil(FLOW_WINDOW / 2))
    let sum = 0
    for (let sample = start; sample < end; sample += 1) sum += rawFlow[sample]
    return sum / (end - start)
  })
  const flows: number[] = []
  for (let index = 0; index < smoothedFlow.length; index += 1) {
    const prior = index ? flows[index - 1] : 0
    if (index < prepSamples) {
      flows.push(0)
      continue
    }
    flows.push(
      clamp(smoothedFlow[index], Math.max(0, prior - FLOW_MAX_STEP), prior + FLOW_MAX_STEP),
    )
  }
  const samples: ExtractionSample[] = weights.map((weightGrams, index) => {
    const flow = flows[index]
    return {
      elapsedMs: index * SAMPLE_MS,
      weightGrams,
      reportedFlow: flow,
      controlFlow: flow,
      predictedFinalGrams: clamp(weightGrams + flow * 1.6, 0, target * 1.3),
      machineContext: input.machineContext,
    }
  })
  const baseStopRatio = clamp((stopMs - windowStartMs) / baseDuration, 0.55, 0.9)
  const stopRatio = clamp(baseStopRatio + (random() * 2 - 1) * 0.04, 0.5, 0.92)
  const stopIndex = Math.max(
    1,
    Math.min(samples.length - 1, Math.floor((PREP_MS + stopRatio * pourDuration) / SAMPLE_MS)),
  )
  const stop = samples[stopIndex]
  const last = samples[samples.length - 1]
  const startedAt = new Date().toISOString()
  const id = `${Date.now()}-dev-${Math.random().toString(36).slice(2, 10)}`
  const summary = {
    ...input.config,
    id,
    startedAt,
    phase: "completed" as const,
    reason: "target" as const,
    durationMs: last.elapsedMs,
    weightGrams: final,
    finalGrams: final,
    errorGrams: final - target,
    controlFlow: 0,
    predictedFinalGrams: final,
    stopConfirmed: true,
    stopElapsedMs: stop.elapsedMs,
    stopWeightGrams: stop.weightGrams,
    stopFlow: Math.max(0.3, stop.reportedFlow ?? 0),
    flowStartedAtMs: 0,
    machineContext: input.machineContext,
    preinfusion: input.preinfusion,
    machineId: input.machineId,
    machineModel: input.machineModel,
    machineFirmware: input.machineFirmware,
    scaleId: input.scaleId,
    scaleModel: input.scaleModel,
    scaleFirmware: input.scaleFirmware,
    model: input.model,
    modelKey: input.modelKey,
    learningApplied: false,
    sampleCount: samples.length,
    isExample: false,
  }
  return {
    summary,
    samples,
    events: [{ elapsedMs: 0, type: "devSimulation" }],
    rawSamples: [],
    machineSamples: [
      {
        elapsedMs: 0,
        stateCode: 1,
        errorCode: 0,
        temperatureC:
          input.machineContext.temperatureC ?? input.machineContext.targetTemperatureC ?? 0,
      },
    ],
  }
}
