import {
  SCALE_MODEL_IDS,
  type LegacySensor,
  type ScaleModelId,
  type WeightUnit,
} from "@espr/blackmirror-ble"
import type {
  Appointment,
  MachineModelId,
  WorkParameters,
  WorkParameterSettings,
  TemperatureSettings,
  TemperatureUnit,
  PcmMode,
} from "@espr/happygo-ble"
import { MODEL_IDS } from "@espr/happygo-ble"

import type {
  ExtractionProfile,
  ExtractionRecord,
  ExtractionSummary,
  ExtractionSample,
  ModelRebuildResult,
  StartExtractionRequest,
} from "../extraction/types"
import type { SessionErrorCode } from "../SessionFailure"

export const MACHINE_MODELS = MODEL_IDS
export const SCALE_MODELS = SCALE_MODEL_IDS
export type DeviceModel = MachineModelId | ScaleModelId
export interface MachinePreset {
  id: string
  createdAt: string
  name: string
  wire: number
  unit: TemperatureUnit
  parameters: WorkParameters
}
export interface PreheatTemperature {
  value: number
  unit: TemperatureUnit
}

export interface DeviceRecord {
  id: string
  name: string
  model: DeviceModel
  category: "machine" | "scale"
  registered: boolean
  state: "connecting" | "pairing" | "verifying" | "ready" | "disconnected" | "failed"
  error?: SessionErrorCode
  appointment?: Appointment | null
  clockSyncedAt?: string | null
  workParameters?: WorkParameterSettings | null
  temperatureSettings?: TemperatureSettings | null
  temperatureUnit?: TemperatureUnit
  automaticExtractionProfile?: ExtractionProfile | null
  preheatTemperature?: PreheatTemperature | null
  preheatExtraction?: boolean
  preheating?: boolean
  preheatFailed?: boolean
  presets?: MachinePreset[]
  operation?: "idle" | "starting" | "running" | "stopping" | "checkDevice"
  operationMode?: PcmMode
  initializing?: boolean
  lastKnown?: LastKnownValues
  commandPending?: boolean
  selected?: boolean
  sensor?: LegacySensor
  temperature?: number | null
  battery?: number | null
  batteryCheckedAtMs?: number | null
  charging?: boolean | null
  full?: boolean | null
  machineState?: number | null
  machineError?: number | null
  weightGrams?: number | null
  flowGramsPerSecond?: number | null
  timerSource?: "app" | "device" | null
  timerSeconds?: number | null
  timerMode?: boolean
  timerRunning?: boolean | null
  timerPaused?: boolean | null
  overloadRaw?: number | null
  unit?: WeightUnit | null
  firmware?: string | null
  hardware?: string | null
  receivedAtMs?: number | null
}
export type LastKnownValues = Pick<
  DeviceRecord,
  | "temperature"
  | "battery"
  | "charging"
  | "full"
  | "machineState"
  | "machineError"
  | "temperatureSettings"
  | "workParameters"
  | "automaticExtractionProfile"
  | "appointment"
  | "clockSyncedAt"
  | "unit"
  | "firmware"
  | "hardware"
  | "overloadRaw"
>
export interface Candidate {
  id: string
  name: string
  rssi: number
  models: DeviceModel[]
}
export interface SessionSnapshot {
  automaticExtraction?: ExtractionSummary
  automaticExtractionSamples?: ExtractionSample[]
  /** Development builds may simulate automatic extraction without a scale. */
  devMode: boolean

  scanning: boolean
  bluetoothState: "poweredOn" | "poweredOff" | "unauthorized" | "unsupported" | "unknown"
  candidates: Candidate[]
  devices: DeviceRecord[]
  error?: SessionErrorCode | null
}
export interface DeviceSession {
  setExtractionLearningInclusion(id: string, included: boolean): Promise<ExtractionRecord>
  saveFailedExtractionRecord(id: string): Promise<void>
  deleteExtractionRecord(id: string): Promise<void>
  retrainExtractionModels(): Promise<ModelRebuildResult>
  startAutomaticExtraction(config: StartExtractionRequest): Promise<void>
  selectAutomaticExtractionPreset(id: string, presetId: string): Promise<void>
  setAutomaticExtractionProfile(id: string, profile: ExtractionProfile): Promise<void>
  ensureAutomaticExtractionProfile(id: string): Promise<void>
  stopAutomaticExtraction(): Promise<void>
  suspendAutomaticExtraction(): Promise<void>
  getExtractionHistory(): Promise<ExtractionSummary[]>
  getExtractionRecord(id: string): Promise<ExtractionRecord | undefined>

  getState(): Promise<SessionSnapshot>
  resume(): Promise<void>
  refreshBatteries(): Promise<void>
  reconnectSaved(): Promise<void>
  scan(): Promise<void>
  stopScan(): Promise<void>
  register(id: string, model?: DeviceModel): Promise<void>
  setAppointment(id: string, value: Appointment): Promise<void>
  syncClock(id: string, date?: Date): Promise<void>
  setWorkParameters(id: string, parameters: WorkParameters): Promise<void>
  refreshSettings(id: string): Promise<void>
  startOperation(id: string, mode: PcmMode): Promise<void>
  stopOperation(id: string): Promise<void>
  refreshMachine(id: string): Promise<void>
  refreshBattery(id: string): Promise<void>
  setTemperature(id: string, value: number, unit: TemperatureUnit): Promise<void>
  startPreheat(
    id: string,
    value: number,
    unit: TemperatureUnit,
    includeExtraction: boolean,
  ): Promise<void>
  setTemperatureUnit(id: string, unit: TemperatureUnit): Promise<void>
  savePreset(id: string, name: string, value: number, unit: TemperatureUnit): Promise<void>
  applyPreset(id: string, presetId: string): Promise<void>
  removePreset(id: string, presetId: string): Promise<void>
  selectDevice(id: string, model?: DeviceModel): Promise<void>
  disconnectDevice(id: string): Promise<void>
  unregister(id: string): Promise<void>
  selectSensor(id: string, sensor: LegacySensor): Promise<void>
  setScaleTimerMode(id: string, enabled: boolean): Promise<void>
  scaleAction(
    id: string,
    action: "tare" | "startTimer" | "pauseTimer" | "resetTimer",
  ): Promise<void>
  addListener(listener: (state: SessionSnapshot) => void): { remove(): void }
}

/** The extraction-history modal only reads, retrains and edits inclusion. */
export type ExtractionHistorySession = Pick<
  DeviceSession,
  | "getExtractionHistory"
  | "getExtractionRecord"
  | "deleteExtractionRecord"
  | "retrainExtractionModels"
  | "setExtractionLearningInclusion"
>

/** The automatic-extraction panel owns profile selection plus its history modal. */
export type AutomaticExtractionSession = Pick<
  DeviceSession,
  | "ensureAutomaticExtractionProfile"
  | "getExtractionHistory"
  | "getExtractionRecord"
  | "deleteExtractionRecord"
  | "retrainExtractionModels"
  | "setExtractionLearningInclusion"
  | "removePreset"
  | "selectAutomaticExtractionPreset"
  | "setAutomaticExtractionProfile"
  | "startAutomaticExtraction"
  | "stopAutomaticExtraction"
  | "saveFailedExtractionRecord"
>

/** Device controls plus the methods their settings sheets use. */
export type EquipmentControlsSession = Pick<
  DeviceSession,
  | "applyPreset"
  | "refreshMachine"
  | "removePreset"
  | "savePreset"
  | "scaleAction"
  | "selectSensor"
  | "setAppointment"
  | "setScaleTimerMode"
  | "setTemperature"
  | "setTemperatureUnit"
  | "setWorkParameters"
  | "startOperation"
  | "startPreheat"
  | "stopOperation"
  | "syncClock"
>

/** Root screen composition: session lifecycle, device controls and the extraction panel. */
export type DevicesScreenSession = Pick<
  DeviceSession,
  | "addListener"
  | "getState"
  | "reconnectSaved"
  | "refreshBatteries"
  | "resume"
  | "scan"
  | "selectDevice"
  | "stopScan"
  | "disconnectDevice"
  | "unregister"
  | "suspendAutomaticExtraction"
  | "applyPreset"
  | "refreshMachine"
  | "removePreset"
  | "savePreset"
  | "scaleAction"
  | "selectSensor"
  | "setAppointment"
  | "setScaleTimerMode"
  | "setTemperature"
  | "setTemperatureUnit"
  | "setWorkParameters"
  | "startOperation"
  | "startPreheat"
  | "stopOperation"
  | "syncClock"
  | "ensureAutomaticExtractionProfile"
  | "getExtractionHistory"
  | "getExtractionRecord"
  | "deleteExtractionRecord"
  | "retrainExtractionModels"
  | "setExtractionLearningInclusion"
  | "selectAutomaticExtractionPreset"
  | "setAutomaticExtractionProfile"
  | "startAutomaticExtraction"
  | "stopAutomaticExtraction"
  | "saveFailedExtractionRecord"
>
