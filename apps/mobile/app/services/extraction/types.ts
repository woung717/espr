export type ExtractionPhase =
  | "measuring"
  | "preparing"
  | "starting"
  | "heating"
  | "extracting"
  | "stopping"
  | "settling"
  | "completed"
  | "fault"
export type ExtractionReason =
  | "preflightFailed"
  | "tareFailed"
  | "target"
  | "manual"
  | "machineStopped"
  | "staleScale"
  | "invalidSample"
  | "cupMoved"
  | "connectionLost"
  | "background"
  | "timeLimit"
  | "stopUnconfirmed"
  | "startFailed"
  | "storageFailed"
  | "interrupted"
export interface PredictionModel {
  version: 6 | 7 | 8 | 9
  coefficients: number[]
  covariance: number[][]
  learnedShots: number
}
export interface PredictionLatency {
  machineStartRttMs?: number
  machineStopRttMs?: number
  machineStatusRttMs?: number
  scaleQueryRttMs?: number
  scaleIntervalMs?: number
  scaleJitterMs?: number
  observedAgeMs?: number
}
export interface MachineExtractionContext {
  targetTemperatureC?: number
  temperatureC?: number
  pressureSetting?: number
  temperatureAgeMs?: number
}
export interface ExtractionSample {
  machineContext?: MachineExtractionContext
  latency?: PredictionLatency
  elapsedMs: number
  weightGrams: number
  reportedFlow: number | null
  controlFlow: number | null
  predictedFinalGrams: number | null
}
export interface ExtractionEvent {
  elapsedMs: number
  type: string
  deviceId?: string
  command?: string
  rttMs?: number
}
export interface PreinfusionSettings {
  enabled: boolean
  timeSeconds: number
  waitSeconds: number
}
/** Snapshot of the preset selected for automatic extraction. */
export interface ExtractionProfile {
  presetId?: string
  name?: string
  wire: number
  unit: "celsius" | "fahrenheit"
  parameters: {
    pressure: number
    soaking: number
    standstill: number
    extraction?: number
  }
}
export interface ExtractionConfig {
  machineContext?: MachineExtractionContext
  preinfusion?: PreinfusionSettings
  /** Temporary extraction recipe selected from the machine's saved presets. */
  profile?: ExtractionProfile
  machineId: string
  scaleId: string
  machineModel: string
  scaleModel: string
  machineFirmware?: string | null
  scaleFirmware?: string | null
  sensor?: string
  mode: "hotExtraction" | "onlyExtraction"
  doseGrams: number
  targetGrams: number
}
/** Payload accepted from a screen; live device identity is filled by the session. */
export type StartExtractionRequest = Pick<
  ExtractionConfig,
  "machineId" | "scaleId" | "mode" | "doseGrams" | "targetGrams" | "profile"
>
/** Payload handed to the native extraction host after device identities are bound. */
export interface NativeExtractionStart extends Omit<ExtractionConfig, "profile"> {
  id: string
  startedAt: string
  machineToken: string
  scaleToken: string
  unit: "g" | "oz"
  modelKey: string
  model?: PredictionModel
}
export interface ExtractionSummary extends Omit<
  ExtractionConfig,
  "doseGrams" | "targetGrams" | "mode"
> {
  doseGrams: number | null
  targetGrams: number | null
  mode: ExtractionConfig["mode"] | null
  source?: {
    app: string
    recordId: string
    name: string
    temperatureC?: number
    createdAtAsReturned?: string
    reportedDurationMs?: number
  }
  preflightRtt?: {
    statistic: "median"
    machineSamplesMs: number[]
    scaleSamplesMs: number[]
    scaleQuerySupported: boolean
    machineStatusRttMs: number
    scaleQueryRttMs: number | null
  }
  includeInRetraining?: boolean
  manuallySaved?: boolean
  isExample?: boolean
  id: string
  startedAt: string
  phase: ExtractionPhase
  reason?: ExtractionReason
  flowStartedAtMs?: number
  durationMs: number
  extractionDurationMs?: number
  extractionStartedAtMs?: number
  timingSource?: "brewCommand" | "temperatureTarget"
  weightGrams: number
  controlFlow: number | null
  predictedFinalGrams: number | null
  finalGrams?: number
  errorGrams?: number
  stopConfirmed: boolean
  stopWeightGrams?: number
  stopFlow?: number
  stopElapsedMs?: number
  model: PredictionModel
  modelKey: string
  learningApplied: boolean
  learningExclusionReason?: "weightJump" | "excessFlow" | "estimatedCorrection"
  correction?: {
    originalId: string
    method: string
    intervalStartMs: number
    intervalEndMs: number
    correctedSamples: number
  }
  predictionFeatures?: number[]
  stopFeatures?: number[]
  decisionLatency?: PredictionLatency
  decisionMachineContext?: MachineExtractionContext
  nextLearnedShots?: number
  sampleCount: number
}
export interface ExtractionRecord {
  summary: ExtractionSummary
  samples: ExtractionSample[]
  events: ExtractionEvent[]
  rawSamples: {
    receivedMonotonicMs: number
    processedMonotonicMs: number
    weightGrams: number | null
    reportedFlow: number | null
    overload: boolean
  }[]
  machineSamples: {
    elapsedMs: number
    stateCode: number
    errorCode: number
    temperatureC: number
  }[]
}
export interface ModelRebuildResult {
  trainedShots: number
  modelCount: number
  excludedShots: number
}
export interface ExtractionStore {
  saveShot?(record: ExtractionRecord): void
  deleteShot(id: string): void
  loadModel(key: string): PredictionModel | undefined
  listShots(): ExtractionSummary[]
  loadShot(id: string): ExtractionRecord | undefined
}
export function modelKey(config: ExtractionConfig) {
  return JSON.stringify([
    config.machineId,
    config.machineModel,
    config.machineFirmware ?? "unknown",
    config.scaleId,
    config.scaleModel,
    config.scaleFirmware ?? "unknown",
    config.sensor ?? "total",
    config.mode,
  ])
}
