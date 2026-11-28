import {
  BlackMirrorDriver,
  identifyManufacturer,
  normalizeUuid,
  gattForModel,
} from "@espr/blackmirror-ble"
import {
  CommandTimeoutError,
  HappyGoDriver,
  identifyAdvertisement,
  temperatureRange,
  temperatureToWire,
  temperatureMatchesWire,
  type TemperatureUnit,
  type PcmMode,
  type WorkParameters,
  type WorkParameterSettings,
  type Appointment,
  commands,
} from "@espr/happygo-ble"

import { restoreLastKnown, updateLastKnown } from "./lastKnownValues"
import { NativeTransport } from "./NativeTransport"
import {
  SessionFailure,
  sessionErrorCode,
  nativeErrorCode,
  type SessionErrorCode,
} from "./SessionFailure"
import type { BleEvent, NativeBle, LinkOptions } from "../../../modules/device-session/NativeBle"
import type {
  Candidate,
  DeviceModel,
  DeviceRecord,
  DeviceSession,
  MachinePreset,
  SessionSnapshot,
} from "../../../modules/device-session/types"
import { MACHINE_MODELS, SCALE_MODELS } from "../../../modules/device-session/types"
import { createSyntheticExtraction, DEV_DEFAULT_PROFILE } from "../extraction/devSimulation"
import { shouldRetainExtraction } from "../extraction/extractionTimeline"
import { machineExtractionContext } from "../extraction/machineContext"
import { NativeExtractionController } from "../extraction/NativeExtractionController"
import { modelKey } from "../extraction/types"
import type {
  ExtractionConfig,
  ExtractionProfile,
  ExtractionRecord,
  ExtractionSample,
  ExtractionStore,
  ExtractionSummary,
  ModelRebuildResult,
  PredictionModel,
} from "../extraction/types"

export type SavedDevice = Pick<
  DeviceRecord,
  | "id"
  | "name"
  | "model"
  | "category"
  | "presets"
  | "temperatureUnit"
  | "preheatTemperature"
  | "selected"
  | "sensor"
  | "operation"
  | "operationMode"
  | "timerMode"
  | "lastKnown"
>
export interface RegistrationStore {
  load(): SavedDevice[]
  save(devices: SavedDevice[]): void
}
export interface EquipmentSessionOptions {
  /** Dev builds simulate automatic extraction when no scale is ready. */
  devMode?: boolean
  /** Playback multiplier for synthetic samples. */
  devSimulationSpeed?: number
}
type DevSimulation = {
  token: number
  timer?: ReturnType<typeof setTimeout>
  record?: ExtractionRecord
  samples: ExtractionSample[]
  index: number
  summary: ExtractionSummary
  published?: boolean
}
type Connection = {
  token: string
  driver: HappyGoDriver | BlackMirrorDriver
  unsubscribe: () => void
}
const models: readonly string[] = [...MACHINE_MODELS, ...SCALE_MODELS]
/** Per-device MTU from the original apps. Both families negotiate MTU before CCCD on Android:
 *  the PCM drops responses when MTU is requested after notifications are registered. */
const MACHINE_LINK: LinkOptions = { mtu: 210, settleMs: 300 }
const SCALE_LINK: LinkOptions = { mtu: 247, settleMs: 0 }
/** A first native open can fail while the previous process's link is being torn down. One hidden
 *  retry keeps the device in "connecting" instead of surfacing a failed first attempt. */
const RETRYABLE_CONNECT: ReadonlySet<SessionErrorCode> = new Set([
  "connectionFailed",
  "timeout",
  "gattUnavailable",
])
const runningStates: Record<PcmMode, number> = { hotExtraction: 1, hotWater: 5, onlyExtraction: 3 }
const stoppedStates = new Set([0, 2, 4, 6])
/** Preheat runs a fixed extraction profile, then restores the machine's previous settings. */
const PREHEAT_PARAMETERS = { pressure: 8, soaking: 0, standstill: 0, extraction: 200 } as const
let sequence = 0
const emptyTelemetry = Object.freeze({
  initializing: false,
  appointment: null,
  clockSyncedAt: null,
  workParameters: null,
  temperatureSettings: null,
  temperature: null,
  battery: null,
  batteryCheckedAtMs: null,
  charging: null,
  full: null,
  weightGrams: null,
  flowGramsPerSecond: null,
  timerSeconds: null,
  timerSource: null,
  timerRunning: false,
  timerPaused: false,
  receivedAtMs: null,
  machineState: null,
  machineError: null,
  overloadRaw: null,
  unit: null,
})

function isMachinePreset(value: unknown): value is MachinePreset {
  if (!value || typeof value !== "object") return false
  const preset = value as Partial<MachinePreset>
  const work = preset.parameters
  return (
    typeof preset.name === "string" &&
    !!preset.name.trim() &&
    typeof preset.wire === "number" &&
    Number.isInteger(preset.wire) &&
    preset.wire >= 0 &&
    preset.wire <= 255 &&
    (preset.unit === "celsius" || preset.unit === "fahrenheit") &&
    !!work &&
    [work.pressure, work.soaking, work.standstill].every(Number.isInteger) &&
    (work.extraction === undefined || Number.isInteger(work.extraction))
  )
}

function workParametersFrom(settings: WorkParameterSettings): WorkParameters {
  return {
    pressure: settings.pressure.value,
    soaking: settings.soaking.value,
    standstill: settings.standstill.value,
    ...(settings.extraction ? { extraction: settings.extraction.value } : {}),
  }
}

function profileFromCurrent(device: DeviceRecord): ExtractionProfile {
  const bounds = device.temperatureSettings
  const work = device.workParameters
  if (!bounds || !work) throw new SessionFailure("deviceUnavailable")
  return {
    wire: bounds.presetWire,
    unit: device.temperatureUnit ?? "celsius",
    parameters: workParametersFrom(work),
  }
}

function validatePresetParameters(device: DeviceRecord, parameters: WorkParameters) {
  const work = device.workParameters
  if (!work || (parameters.extraction !== undefined && !work.extraction))
    throw new SessionFailure("invalidSetting")
  const keys: (keyof WorkParameters)[] = ["pressure", "soaking", "standstill"]
  if (work.extraction) keys.push("extraction")
  for (const key of keys) {
    const value = parameters[key]
    const bounds = work[key]!
    if (
      value == null ||
      !Number.isInteger(value) ||
      value < bounds.min ||
      value > bounds.max ||
      (key === "extraction" && (value - bounds.min) % 10 !== 0)
    )
      throw new SessionFailure("invalidSetting")
  }
}

/** Identity verification publishes a registered connection; remaining queries hydrate its display. */
export class EquipmentSession implements DeviceSession {
  private foreground = true
  private readonly automatic: NativeExtractionController
  private state: SessionSnapshot = {
    devMode: false,
    scanning: false,
    bluetoothState: "unknown",
    candidates: [],
    devices: [],
  }
  private readonly legacyTimers = new Map<
    string,
    { elapsed: number; started?: number; tick?: ReturnType<typeof setInterval> }
  >()
  private readonly scaleTimerEdges = new Map<string, { weight: number | null; starting: boolean }>()
  private readonly pendingCommands = new Set<string>()
  private readonly backgroundReads = new Map<string, Promise<void>>()
  private readonly preheats = new Map<
    string,
    {
      wire: number
      parameters: WorkParameters
      phase: "starting" | "running"
      attempts: number
    }
  >()
  private readonly preheatTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private automaticRestore?: {
    machineId: string
    wire: number
    unit: TemperatureUnit
    parameters: WorkParameters
    attempts: number
  }
  private automaticRestoreTimer?: ReturnType<typeof setTimeout>
  private devSimulation?: DevSimulation
  private devSequence = 0
  private readonly changingCategories = new Set<DeviceRecord["category"]>()
  private get changingEquipment() {
    return this.changingCategories.size > 0
  }
  private categoryHasCommand(category: DeviceRecord["category"]) {
    return [...this.pendingCommands].some((id) => this.device(id)?.category === category)
  }
  private restoring?: Promise<void>
  private reconnectingSaved?: Promise<void>
  private readonly manuallyDisconnected = new Set<string>()
  private readonly reconnecting = new Set<string>()
  private readonly reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly reconnectAttempts = new Map<string, number>()
  private cacheDirty = false
  private cacheTimer?: ReturnType<typeof setTimeout>
  private disposed = false
  private readonly listeners = new Set<(state: SessionSnapshot) => void>()
  private readonly connections = new Map<string, Connection>()
  private readonly nativeSubscription: { remove(): void }
  constructor(
    private readonly native: NativeBle,
    private readonly store: RegistrationStore,
    private readonly extractionStore?: ExtractionStore,
    private readonly options: EquipmentSessionOptions = {},
  ) {
    this.state.devMode = options.devMode === true
    try {
      const savedDevices = store.load()
      this.state.devices = savedDevices
        .filter(
          (record) =>
            models.includes(record.model) &&
            typeof record.id === "string" &&
            ["machine", "scale"].includes(record.category),
        )
        .map((record) => ({
          ...record,
          presets: (Array.isArray(record.presets) ? record.presets.filter(isMachinePreset) : [])
            .map((preset, index) => ({
              ...preset,
              id: preset.id || `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
              // Older snapshots were appended in save order without timestamps.
              createdAt: Number.isFinite(Date.parse(preset.createdAt))
                ? preset.createdAt
                : new Date(index).toISOString(),
            }))
            .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)),
          operation:
            record.operation && record.operation !== "idle"
              ? ("checkDevice" as const)
              : ("idle" as const),
          timerRunning: false,
          timerPaused: false,
          registered: true,
          state: "disconnected",
        }))
      if (
        this.state.devices.some(
          (device) =>
            JSON.stringify(device.presets) !==
            JSON.stringify(savedDevices.find((saved) => saved.id === device.id)?.presets),
        )
      ) {
        store.save(this.state.devices.map((device) => this.saved(device)))
      }
    } catch {
      this.state.error = "storageFailed"
    }
    this.automatic = new NativeExtractionController(native, (summary, samples) => {
      this.state.automaticExtraction = summary
      this.state.automaticExtractionSamples = samples
      if (summary.phase === "completed" || summary.phase === "fault") this.queueAutomaticRestore()
      this.emit()
    })
    this.nativeSubscription = native.addListener("onEvent", (event) => this.onNative(event))
  }
  async getExtractionHistory() {
    const saved = this.extractionStore?.listShots() ?? []
    const native = this.native.getExtractionHistory
      ? (JSON.parse(await this.native.getExtractionHistory()) as typeof saved)
      : []
    return [...new Map([...saved, ...native].map((shot) => [shot.id, shot])).values()]
      .filter(shouldRetainExtraction)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  }
  async getExtractionRecord(id: string) {
    const native = await this.native.getExtractionRecord?.(id)
    return native ? JSON.parse(native) : this.extractionStore?.loadShot(id)
  }
  async setExtractionLearningInclusion(id: string, included: boolean) {
    if (this.automatic.active) throw new SessionFailure("operationActive")
    if (!this.native.setExtractionLearningInclusion) throw new SessionFailure("deviceUnavailable")
    return JSON.parse(await this.native.setExtractionLearningInclusion(id, included))
  }
  async saveFailedExtractionRecord(id: string) {
    if (this.automatic.active) throw new SessionFailure("operationActive")
    if (!this.native.saveFailedExtractionRecord) throw new SessionFailure("deviceUnavailable")
    await this.native.saveFailedExtractionRecord(id)
  }
  async deleteExtractionRecord(id: string) {
    if (this.automatic.active) throw new SessionFailure("operationActive")
    if (!this.native.deleteExtractionRecord) throw new SessionFailure("deviceUnavailable")
    const seeds: Record<string, PredictionModel> = {}
    for (const shot of this.extractionStore?.listShots() ?? []) {
      const model = this.extractionStore?.loadModel(shot.modelKey)
      if (model) seeds[shot.modelKey] = model
    }
    await this.native.deleteExtractionRecord(id, JSON.stringify(seeds))
    this.extractionStore?.deleteShot(id)
    this.automatic.forget(id)
    if (this.state.automaticExtraction?.id === id) {
      this.state.automaticExtraction = undefined
      this.state.automaticExtractionSamples = undefined
      this.emit()
    }
  }
  async retrainExtractionModels(): Promise<ModelRebuildResult> {
    if (this.automatic.active) throw new SessionFailure("operationActive")
    if (!this.native.retrainExtractionModels) throw new SessionFailure("deviceUnavailable")
    const legacy = (this.extractionStore?.listShots() ?? [])
      .map((shot) => this.extractionStore?.loadShot(shot.id))
      .filter(Boolean)
    return JSON.parse(
      await this.native.retrainExtractionModels(JSON.stringify(legacy)),
    ) as ModelRebuildResult
  }
  async startAutomaticExtraction(config: ExtractionConfig) {
    if (this.disposed || !this.foreground) throw new SessionFailure("deviceUnavailable")
    if (this.automatic?.active || this.automaticRestore || this.devSimulation || this.preheats.size)
      throw new SessionFailure("operationActive")
    if (!this.options.devMode && this.activeOperation()) throw new SessionFailure("operationActive")
    if (
      !Number.isFinite(config.doseGrams) ||
      config.doseGrams < 1 ||
      config.doseGrams > 40 ||
      !Number.isFinite(config.targetGrams) ||
      config.targetGrams < 1 ||
      config.targetGrams > 200 ||
      !["hotExtraction", "onlyExtraction"].includes(config.mode)
    )
      throw new SessionFailure("invalidSetting")
    const { profile, ...baseConfig } = config
    const candidateMachine = this.selectedDevice("machine")
    const machineReady =
      !!candidateMachine &&
      candidateMachine.id === config.machineId &&
      candidateMachine.state === "ready" &&
      !candidateMachine.initializing &&
      !candidateMachine.commandPending &&
      candidateMachine.operation === "idle" &&
      !this.activeOperation()
    const candidateScale = this.selectedDevice("scale")
    const scaleReady =
      !!candidateScale &&
      candidateScale.id === config.scaleId &&
      candidateScale.state === "ready" &&
      !candidateScale.initializing &&
      !candidateScale.commandPending
    if (this.options.devMode && (!machineReady || !scaleReady)) {
      await this.startDevAutomaticExtraction(config, baseConfig)
      return
    }
    const checkAvailable = () => {
      const machine = this.selectedDevice("machine")
      const scale = this.selectedDevice("scale")
      if (
        !machine ||
        !scale ||
        machine.id !== config.machineId ||
        scale.id !== config.scaleId ||
        [machine, scale].some(
          (d) =>
            d.state !== "ready" ||
            d.initializing ||
            d.commandPending ||
            this.changingCategories.has(d.category),
        ) ||
        this.pendingCommands.size ||
        this.state.scanning
      )
        throw new SessionFailure("deviceUnavailable")
      return { machine, scale }
    }
    const selected = checkAvailable()
    const machineConnection = this.connections.get(selected.machine.id)
    const scaleConnection = this.connections.get(selected.scale.id)
    try {
      await this.automatic.start(async () => {
        // Reserve automatic control before draining queries so no new reads or commands can race.
        await Promise.all([...this.backgroundReads.values()])
        if (this.disposed || !this.foreground) throw new SessionFailure("deviceUnavailable")
        if (this.activeOperation()) throw new SessionFailure("operationActive")
        const { machine, scale } = checkAvailable()
        if (
          this.connections.get(machine.id) !== machineConnection ||
          this.connections.get(scale.id) !== scaleConnection
        )
          throw new SessionFailure("deviceUnavailable")
        const current = this.device(machine.id) ?? machine
        const stored =
          current.automaticExtractionProfile ?? current.lastKnown?.automaticExtractionProfile
        const recipe = profile ?? stored ?? profileFromCurrent(current)
        await this.applyAutomaticRecipe(current, recipe)
        if (!stored) this.savePatch(current.id, { automaticExtractionProfile: recipe })
        const bound = this.device(machine.id) ?? machine
        // Bind actual connected identities, never caller-provided model metadata.
        const actual = {
          ...baseConfig,
          machineModel: machine.model,
          scaleModel: scale.model,
          machineFirmware: machine.firmware,
          scaleFirmware: scale.firmware,
          sensor: scale.sensor,
          machineContext: machineExtractionContext(bound, performance.now()),
          preinfusion: bound.workParameters
            ? {
                enabled: bound.workParameters.soaking.value > 0,
                timeSeconds: bound.workParameters.soaking.value,
                waitSeconds: bound.workParameters.standstill.value,
              }
            : undefined,
        }
        const machineToken = this.connections.get(machine.id)?.token
        const scaleToken = this.connections.get(scale.id)?.token
        if (!machineToken || !scaleToken || (!scale.unit && scale.model !== "OLD_DOUBLE"))
          throw new SessionFailure("deviceUnavailable")
        const key = modelKey(actual)
        return {
          ...actual,
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
          startedAt: new Date().toISOString(),
          machineToken,
          scaleToken,
          unit: scale.unit ?? "g",
          modelKey: key,
          model: this.extractionStore?.loadModel(key),
        }
      })
    } catch (error) {
      await this.restoreAutomaticSettings().catch(() => {})
      throw error
    }
  }

  private async startDevAutomaticExtraction(
    config: ExtractionConfig,
    baseConfig: Omit<ExtractionConfig, "profile">,
  ) {
    const machine = this.selectedDevice("machine")
    const token = ++this.devSequence
    const run: DevSimulation = {
      token,
      index: 0,
      samples: [],
      summary: {
        ...baseConfig,
        id: `${Date.now()}-dev-pending`,
        startedAt: new Date().toISOString(),
        phase: "starting",
        durationMs: 0,
        weightGrams: 0,
        controlFlow: null,
        predictedFinalGrams: null,
        stopConfirmed: false,
        model: { version: 9, coefficients: [], covariance: [], learnedShots: 0 },
        modelKey: "",
        learningApplied: false,
        sampleCount: 0,
      },
    }
    this.devSimulation = run
    try {
      await Promise.all([...this.backgroundReads.values()])
      if (this.disposed || !this.foreground) throw new SessionFailure("deviceUnavailable")
      // Dev playback never writes or operates a machine. A connected machine only
      // supplies the last-known/default context if no profile was supplied.
      const current =
        machine && machine.state === "ready" ? (this.device(machine.id) ?? machine) : undefined
      const stored =
        machine?.automaticExtractionProfile ?? machine?.lastKnown?.automaticExtractionProfile
      let recipe = config.profile ?? stored
      if (!recipe && current?.temperatureSettings && current.workParameters)
        recipe = profileFromCurrent(current)
      recipe ??= DEV_DEFAULT_PROFILE
      if (machine && !stored) this.savePatch(machine.id, { automaticExtractionProfile: recipe })
      const targetTemperatureC = Math.round((recipe.wire - 32) / 1.8)
      const measured = current?.temperature
      const machineContext = {
        targetTemperatureC,
        temperatureC: measured != null && Number.isFinite(measured) ? measured : targetTemperatureC,
        pressureSetting: recipe.parameters.pressure,
        temperatureAgeMs: 0,
      }
      const preinfusion = {
        enabled: recipe.parameters.soaking > 0,
        timeSeconds: recipe.parameters.soaking,
        waitSeconds: recipe.parameters.standstill,
      }
      const actual = {
        ...baseConfig,
        machineId: machine?.id ?? (config.machineId || "dev-machine"),
        machineModel: machine?.model ?? (config.machineModel || "PCM03SMAX"),
        scaleId: config.scaleId || "dev-simulation",
        scaleModel: config.scaleModel || "BASIC3",
        machineFirmware: machine?.firmware ?? "dev-simulation",
        scaleFirmware: "dev-simulation",
        sensor: undefined,
        machineContext,
        preinfusion,
      }
      const key = modelKey(actual)
      const summary: ExtractionSummary = {
        ...actual,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        startedAt: new Date().toISOString(),
        phase: "starting",
        durationMs: 0,
        weightGrams: 0,
        controlFlow: null,
        predictedFinalGrams: null,
        stopConfirmed: false,
        model: this.extractionStore?.loadModel(key) ?? {
          version: 9,
          coefficients: [],
          covariance: [],
          learnedShots: 0,
        },
        modelKey: key,
        learningApplied: false,
        sampleCount: 0,
      }
      run.summary = summary
      this.automatic.receive(JSON.stringify({ state: summary, samples: [] }))
      run.published = true
      const history = await this.devHistoryRecords().catch(() => [])
      if (this.devSimulation?.token !== run.token || this.disposed || !this.foreground) return
      const record = createSyntheticExtraction({
        config: actual,
        profile: recipe,
        machineContext: actual.machineContext,
        preinfusion: actual.preinfusion,
        machineId: actual.machineId,
        machineModel: actual.machineModel,
        scaleId: actual.scaleId,
        scaleModel: actual.scaleModel,
        machineFirmware: actual.machineFirmware,
        scaleFirmware: actual.scaleFirmware,
        model: summary.model,
        modelKey: key,
        history,
      })
      run.record = record
      run.samples = record.samples
      run.summary = record.summary
      run.index = 0
      this.scheduleDevTick(run, 0)
    } catch (error) {
      if (this.devSimulation?.token === run.token) {
        if (run.published)
          this.automatic.receive(
            JSON.stringify({
              state: {
                ...run.summary,
                phase: "fault",
                reason: "startFailed",
                stopConfirmed: false,
                durationMs: 0,
                weightGrams: 0,
                sampleCount: 0,
              },
              samples: [],
            }),
          )
        this.devSimulation = undefined
      }
      await this.restoreAutomaticSettings().catch(() => {})
      throw error
    }
  }
  private async devHistoryRecords() {
    const records: ExtractionRecord[] = []
    for (const summary of (await this.getExtractionHistory()).slice(0, 12)) {
      const record = await this.getExtractionRecord(summary.id).catch(() => undefined)
      if (record?.samples.length) records.push(record)
    }
    return records
  }
  private get devInterval() {
    const speed = Math.min(50, Math.max(1, this.options.devSimulationSpeed ?? 4))
    return Math.max(1, Math.round(100 / speed))
  }
  private scheduleDevTick(run: DevSimulation, delay = this.devInterval) {
    if (this.devSimulation !== run) return
    run.timer = setTimeout(() => this.devTick(run), delay)
  }
  private devTick(run: DevSimulation) {
    if (this.devSimulation !== run || !run.record) return
    run.timer = undefined
    const record = run.record
    if (run.index >= record.samples.length) {
      this.devSimulation = undefined
      this.saveDevRecord(record)
      this.automatic.receive(JSON.stringify({ state: record.summary, samples: record.samples }))
      return
    }
    const sample = record.samples[run.index]
    const live: ExtractionSummary = {
      ...record.summary,
      phase: "extracting",
      durationMs: sample.elapsedMs,
      weightGrams: sample.weightGrams,
      controlFlow: sample.controlFlow,
      predictedFinalGrams: sample.predictedFinalGrams,
      stopConfirmed: false,
      finalGrams: undefined,
      errorGrams: undefined,
      stopElapsedMs: undefined,
      stopWeightGrams: undefined,
      stopFlow: undefined,
      sampleCount: run.index + 1,
    }
    this.automatic.receive(
      JSON.stringify({ state: live, samples: record.samples.slice(0, run.index + 1) }),
    )
    run.index += 1
    this.scheduleDevTick(run)
  }
  private saveDevRecord(record: ExtractionRecord) {
    try {
      this.extractionStore?.saveShot?.(record)
    } catch {
      this.state.error = "storageFailed"
      this.emit()
    }
  }
  private stopDevSimulation(reason: "manual" | "background" | "connectionLost") {
    const run = this.devSimulation
    if (!run) return
    if (run.timer) clearTimeout(run.timer)
    this.devSimulation = undefined
    this.devSequence += 1
    if (!run.record) {
      if (run.published)
        this.automatic.receive(
          JSON.stringify({
            state: {
              ...run.summary,
              phase: reason === "manual" ? "completed" : "fault",
              reason,
              stopConfirmed: reason === "manual",
              sampleCount: 0,
            },
            samples: [],
          }),
        )
      return
    }
    const samples = run.record.samples.slice(0, Math.max(1, run.index))
    const last = samples[samples.length - 1]
    const summary: ExtractionSummary = {
      ...run.record.summary,
      phase: reason === "manual" ? "completed" : "fault",
      reason,
      durationMs: last.elapsedMs,
      weightGrams: last.weightGrams,
      finalGrams: last.weightGrams,
      errorGrams: last.weightGrams - (run.record.summary.targetGrams ?? 0),
      controlFlow: last.controlFlow,
      predictedFinalGrams: last.predictedFinalGrams,
      stopConfirmed: reason === "manual",
      stopElapsedMs: last.elapsedMs,
      stopWeightGrams: last.weightGrams,
      stopFlow: Math.max(0, last.reportedFlow ?? 0),
      sampleCount: samples.length,
      learningApplied: false,
    }
    const record = { ...run.record, summary, samples }
    this.saveDevRecord(record)
    this.automatic.receive(JSON.stringify({ state: summary, samples }))
  }

  async selectAutomaticExtractionPreset(id: string, presetId: string) {
    if (this.activeOperation() || this.automatic?.active || this.automaticRestore)
      throw new SessionFailure("operationActive")
    const device = this.device(id)
    if (!device || device.category !== "machine" || !device.registered)
      throw new SessionFailure("deviceUnavailable")
    const preset = device.presets?.find((item) => item.id === presetId)
    if (!preset) throw new SessionFailure("invalidSetting")
    this.savePatch(id, {
      automaticExtractionProfile: {
        presetId: preset.id,
        name: preset.name,
        wire: preset.wire,
        unit: preset.unit,
        parameters: { ...preset.parameters },
      },
    })
  }

  /**
   * Stores a manual automatic-extraction profile in the phone-side display cache.
   * It is applied only when a shot starts and never written to the machine here.
   */
  async setAutomaticExtractionProfile(id: string, profile: ExtractionProfile) {
    if (this.activeOperation() || this.automatic?.active || this.automaticRestore)
      throw new SessionFailure("operationActive")
    const device = this.device(id)
    const bounds = device?.temperatureSettings
    const work = device?.workParameters
    if (!device || device.category !== "machine" || !device.registered || !bounds || !work)
      throw new SessionFailure("deviceUnavailable")
    const parameters = { ...profile.parameters }
    validatePresetParameters(device, parameters)
    const value =
      profile.unit === "fahrenheit" ? profile.wire : Math.round((profile.wire - 32) / 1.8)
    const range = temperatureRange(bounds.minWire, bounds.maxWire, profile.unit)
    if (value < range.min || value > range.max) throw new SessionFailure("invalidSetting")
    this.savePatch(id, {
      automaticExtractionProfile: {
        wire: profile.wire,
        unit: profile.unit,
        parameters,
      },
    })
  }

  /** First automatic-extraction entry captures the machine's current settings. */
  async ensureAutomaticExtractionProfile(id: string) {
    if (this.activeOperation() || this.automatic?.active || this.automaticRestore) return
    const device = this.device(id)
    if (
      !device ||
      device.category !== "machine" ||
      !device.registered ||
      device.state !== "ready" ||
      device.automaticExtractionProfile ||
      device.lastKnown?.automaticExtractionProfile
    )
      return
    this.savePatch(id, { automaticExtractionProfile: profileFromCurrent(device) })
  }

  async stopAutomaticExtraction() {
    if (this.devSimulation) {
      this.stopDevSimulation("manual")
      return
    }
    await this.automatic?.stop("manual")
  }
  async suspendAutomaticExtraction() {
    this.foreground = false
    if (this.devSimulation) {
      this.stopDevSimulation("background")
      return
    }
    await this.automatic?.stop("background")
  }
  private checkAutomaticLink(id: string) {
    const shot = this.state.automaticExtraction
    if (this.devSimulation) return
    if (this.automatic?.active && (shot?.machineId === id || shot?.scaleId === id))
      void this.automatic.stop("connectionLost")
  }
  private snapshot(): SessionSnapshot {
    return { ...this.state }
  }
  private emit() {
    for (const listener of this.listeners) {
      try {
        listener(this.snapshot())
      } catch {
        /* A consumer must not interrupt a device session. */
      }
    }
  }
  private device(id: string) {
    return this.state.devices.find((device) => device.id === id)
  }
  private patch(id: string, patch: Partial<DeviceRecord>) {
    const device = this.device(id)
    if (device) {
      // Replace the record instead of mutating it: untouched devices keep their
      // identity, and every emit stays a cheap shallow copy.
      const lastKnown = updateLastKnown(device.lastKnown, patch)
      this.state.devices = this.state.devices.map((item) =>
        item === device ? { ...device, ...patch, lastKnown } : item,
      )
      if (device.registered && lastKnown !== device.lastKnown) {
        this.cacheDirty = true
        this.cacheTimer ??= setTimeout(() => this.persistDisplayCache(), 1000)
      }
      this.emit()
    }
  }
  private persistDisplayCache() {
    if (this.cacheTimer) clearTimeout(this.cacheTimer)
    this.cacheTimer = undefined
    if (this.disposed || !this.cacheDirty) return
    try {
      this.store.save(
        this.state.devices
          .filter((device) => device.registered)
          .map((device) => this.saved(device)),
      )
      this.cacheDirty = false
    } catch {
      // Display caching is best effort and must not interrupt a live connection.
    }
  }
  addListener(_event: "onState", listener: (state: SessionSnapshot) => void) {
    this.listeners.add(listener)
    return {
      remove: () => {
        this.listeners.delete(listener)
      },
    }
  }
  async getState() {
    Object.assign(this.state, await this.native.getState())
    return this.snapshot()
  }
  resume(): Promise<void> {
    this.foreground = true
    void this.automatic.resume().catch(() => {})
    if (this.disposed) return Promise.resolve()
    this.restoring ??= this.restoreSaved().finally(() => {
      this.restoring = undefined
    })
    return this.restoring
  }
  async refreshBatteries() {
    if (this.disposed || this.state.scanning || this.automatic?.active) return
    for (const category of ["machine", "scale"] as const) {
      const selected = this.selectedDevice(category)
      if (selected?.state === "ready") await this.refreshBattery(selected.id).catch(() => {})
    }
  }
  reconnectSaved(): Promise<void> {
    if (this.automatic?.active) return Promise.reject(new SessionFailure("operationActive"))
    if (this.disposed) return Promise.resolve()
    this.reconnectingSaved ??= this.reopenSaved().finally(() => {
      this.reconnectingSaved = undefined
    })
    return this.reconnectingSaved
  }
  private async reopenSaved() {
    await this.restoring
    if (this.disposed) return
    await this.native.stopScan()
    for (const category of ["machine", "scale"] as const) {
      if (this.disposed) return
      if (this.changingCategories.has(category) || this.categoryHasCommand(category)) continue
      this.changingCategories.add(category)
      try {
        const selected = this.selectedDevice(category)
        if (!selected) continue
        const connection = this.connections.get(selected.id)
        if (selected.state === "ready" && connection) {
          try {
            const pending = this.backgroundReads.get(selected.id)
            if (pending) await pending
            else if (connection.driver instanceof HappyGoDriver)
              await connection.driver.getDeviceState()
            else if (selected.model === "OLD_DOUBLE") await connection.driver.getDeviceInfo()
            else await connection.driver.getBattery()
            if (
              this.connections.get(selected.id) === connection &&
              this.device(selected.id)?.state === "ready"
            )
              continue
          } catch {
            // Reopen only the device whose read failed; healthy peers keep their link.
          }
        }
        if (this.disposed) return
        const timer = this.reconnectTimers.get(selected.id)
        if (timer) clearTimeout(timer)
        this.reconnectTimers.delete(selected.id)
        this.reconnectAttempts.delete(selected.id)
        this.backgroundReads.delete(selected.id)
        if (selected.operation && selected.operation !== "idle")
          this.rememberOperation(selected.id, "checkDevice")
        this.patch(selected.id, { ...emptyTelemetry, state: "disconnected", error: undefined })
        await this.register(selected.id)
      } finally {
        this.changingCategories.delete(category)
      }
    }
  }
  private async restoreSaved() {
    if (this.automatic?.active) return
    const adapter = await this.native.getState()
    Object.assign(this.state, adapter)
    if (
      adapter.bluetoothState !== "poweredOn" ||
      this.disposed ||
      this.changingEquipment ||
      this.pendingCommands.size ||
      this.state.scanning
    )
      return
    for (const category of ["machine", "scale"] as const) {
      if (this.disposed) return
      const selected = this.selectedDevice(category)
      if (!selected || this.manuallyDisconnected.has(selected.id)) continue
      try {
        if (selected.state === "ready") await this.refreshBattery(selected.id)
        else if (["failed", "disconnected"].includes(selected.state))
          await this.selectDevice(selected.id)
      } catch (error) {
        this.state.error = sessionErrorCode(error)
        this.emit()
      }
    }
  }
  private selectedDevice(category: DeviceRecord["category"]) {
    const saved = this.state.devices.filter(
      (device) => device.registered && device.category === category,
    )
    return saved.find((device) => device.selected) ?? saved[0]
  }
  private reconnectable(id: string) {
    const record = this.device(id)
    return (
      record?.registered &&
      !this.manuallyDisconnected.has(id) &&
      this.selectedDevice(record.category)?.id === id &&
      ["failed", "disconnected"].includes(record.state)
    )
  }
  private scheduleReconnect(id: string) {
    const attempts = this.reconnectAttempts.get(id) ?? 0
    if (this.disposed || !this.reconnectable(id) || attempts >= 3 || this.reconnectTimers.has(id))
      return
    this.reconnectTimers.set(
      id,
      setTimeout(
        () => {
          this.reconnectTimers.delete(id)
          void this.reconnect(id).catch(() => this.scheduleReconnect(id))
        },
        2000 * 2 ** attempts,
      ),
    )
  }
  private async reconnect(id: string) {
    if (this.disposed || this.automatic?.active || !this.reconnectable(id)) return
    const adapter = await this.native.getState()
    if (adapter.bluetoothState !== "poweredOn" || this.disposed) return
    if (this.changingEquipment || this.pendingCommands.size || this.restoring || adapter.scanning) {
      this.scheduleReconnect(id)
      return
    }
    const attempts = this.reconnectAttempts.get(id) ?? 0
    if (attempts >= 3 || !this.reconnectable(id)) return
    this.reconnectAttempts.set(id, attempts + 1)
    this.reconnecting.add(id)
    try {
      await this.selectDevice(id)
    } finally {
      this.reconnecting.delete(id)
      this.scheduleReconnect(id)
    }
  }
  async scan() {
    if (this.automatic?.active) throw new SessionFailure("operationActive")
    this.state.error = undefined
    this.state.candidates = []
    const adapter = await this.native.getState()
    Object.assign(this.state, adapter)
    if (adapter.bluetoothState !== "poweredOn") {
      this.state.error = adapter.bluetoothState
      this.emit()
      return
    }
    await this.native.scan()
  }
  async stopScan() {
    await this.native.stopScan()
  }
  private onNative(event: BleEvent) {
    if (event.type === "extraction") {
      this.automatic.receive(event.snapshot)
      return
    }
    if (event.type === "adapter") {
      const wasPoweredOn = this.state.bluetoothState === "poweredOn"
      this.state.scanning = event.scanning
      this.state.bluetoothState = event.bluetoothState
      if (event.bluetoothState !== "poweredOn") {
        if (this.devSimulation) this.stopDevSimulation("connectionLost")
        else void this.automatic?.stop("connectionLost")
      }
      this.emit()
      if (!wasPoweredOn && event.bluetoothState === "poweredOn") void this.resume().catch(() => {})
    } else if (event.type === "scanError") {
      this.state.error = nativeErrorCode(event.code)
      this.emit()
    } else if (event.type === "discovery") {
      const hint = identifyAdvertisement(event.name)
      if (hint?.family === "bootloader") return
      const scale = event.manufacturer
        ? identifyManufacturer(Uint8Array.from(event.manufacturer))
        : undefined
      const found =
        scale && SCALE_MODELS.includes(scale.model as (typeof SCALE_MODELS)[number])
          ? [scale.model as DeviceModel]
          : hint?.family === "pcm"
            ? [...MACHINE_MODELS]
            : event.services.some(
                  (uuid) => normalizeUuid(uuid) === "0000181d-0000-1000-8000-00805f9b34fb",
                )
              ? ["OLD_DOUBLE" as const]
              : event.services.some(
                    (uuid) => normalizeUuid(uuid) === "0000fff0-0000-1000-8000-00805f9b34fb",
                  )
                ? /^TIMEMORE|Black.?Mirror/i.test(event.name)
                  ? SCALE_MODELS.filter((model) => model !== "OLD_DOUBLE")
                  : []
                : []
      if (!found.length) return
      const candidate: Candidate = {
        id: event.id,
        name: event.name,
        rssi: event.rssi,
        models: found,
      }
      this.state.candidates = [
        ...this.state.candidates.filter((item) => item.id !== event.id),
        candidate,
      ]
      this.emit()
    } else if (event.type === "phase" && this.connections.get(event.id)?.token === event.token)
      this.patch(event.id, { state: event.phase })
  }
  async register(id: string, requestedModel?: DeviceModel) {
    if (this.automatic?.active) throw new SessionFailure("operationActive")
    const existing = this.device(id)
    const candidate = this.state.candidates.find((item) => item.id === id)
    const expectedModel = requestedModel ?? (existing?.registered ? existing.model : undefined)
    const model = expectedModel ?? candidate?.models[0]

    this.state.error = undefined
    const locked = this.activeOperation()
    if (locked && locked.id !== id && !this.device(id)?.selected)
      throw new SessionFailure("operationActive")
    if (!model || !models.includes(model)) {
      this.state.error = "unsupportedModel"
      this.emit()
      return
    }
    const category = MACHINE_MODELS.includes(model as (typeof MACHINE_MODELS)[number])
      ? "machine"
      : "scale"
    if (this.categoryHasCommand(category)) throw new SessionFailure("categoryBusy")
    if (
      this.state.devices.some(
        (device) =>
          device.category === category && !["failed", "disconnected"].includes(device.state),
      )
    ) {
      this.state.error = "categoryBusy"
      this.emit()
      return
    }
    if (!candidate && !existing?.registered) {
      this.state.error = "deviceUnavailable"
      this.emit()
      return
    }
    if (existing?.registered && existing.model !== model) {
      this.state.error = "modelMismatch"
      this.emit()
      return
    }
    this.manuallyDisconnected.delete(id)
    const record: DeviceRecord = {
      ...existing,
      ...restoreLastKnown(existing?.lastKnown),
      id,
      ...(category === "scale" ? { weightGrams: 0, timerSeconds: 0, flowGramsPerSecond: 0 } : {}),
      name: candidate?.name ?? existing?.name ?? model,
      model,
      category,
      registered: existing?.registered ?? false,
      state: "connecting",
      timerRunning: false,
      timerPaused: false,
    }
    this.state.devices = [...this.state.devices.filter((device) => device.id !== id), record]
    this.emit()
    try {
      await this.native.stopScan()
      const old = this.connections.get(id)
      if (old) {
        old.unsubscribe()
        await old.driver.disconnect().catch(() => {})
        this.connections.delete(id)
      }
      this.clearLegacyTimer(id)
      this.scaleTimerEdges.delete(id)
    } catch {
      this.state.error = "connectionFailed"
      this.patch(id, { state: "failed", error: "connectionFailed" })
      return
    }
    const token = `${id}:${++sequence}`
    const transport = new NativeTransport(
      this.native,
      id,
      token,
      category === "scale" && model !== "OLD_DOUBLE",
      gattForModel(category === "scale" ? (model as (typeof SCALE_MODELS)[number]) : "DOT"),
      category === "machine" ? MACHINE_LINK : SCALE_LINK,
    )
    let driver: HappyGoDriver | BlackMirrorDriver
    let verified = false
    let unsubscribe: () => void
    const current = () => this.connections.get(id)?.token === token && this.device(id) != null
    const disconnected = () => {
      this.checkAutomaticLink(id)
      if (!current()) return
      this.persistDisplayCache()
      this.clearLegacyTimer(id)
      this.scaleTimerEdges.delete(id)
      if (this.device(id)?.operation && this.device(id)?.operation !== "idle")
        this.rememberOperation(id, "checkDevice")
      this.patch(id, { ...emptyTelemetry, state: "disconnected" })
      if (!this.backgroundReads.has(id)) this.scheduleReconnect(id)
    }
    if (category === "machine") {
      const machine = new HappyGoDriver(transport, model as (typeof MACHINE_MODELS)[number], {
        queryAttempts: 3,
        queryTimeoutMs: 1500,
      })
      driver = machine
      unsubscribe = machine.onEvent((event) => {
        if (!current()) return
        if (event.type === "connection" && !event.connected) disconnected()
        if (event.type === "response" && event.response.kind === "deviceInfo") {
          verified =
            !!event.response.model && (!expectedModel || event.response.model === expectedModel)
          this.patch(id, {
            ...(verified ? { model: event.response.model } : {}),
            firmware: event.response.firmwareVersion,
            hardware: event.response.hardwareVersion,
          })
        }
        if (event.type === "response" && event.response.kind === "appointment")
          this.patch(id, { appointment: event.response.value })
        if (event.type === "response" && event.response.kind === "workParameters")
          this.patch(id, { workParameters: event.response })
        if (event.type === "response" && event.response.kind === "temperatureSettings")
          this.patch(id, { temperatureSettings: event.response })
        if (event.type === "response" && event.response.kind === "status") {
          const status = event.response
          const activeMode = (Object.keys(runningStates) as PcmMode[]).find(
            (mode) => runningStates[mode] === status.stateCode,
          )
          if (activeMode) {
            this.rememberOperation(id, "running", activeMode)
            const preheat = this.preheats.get(id)
            if (preheat) preheat.phase = "running"
          } else if (stoppedStates.has(status.stateCode)) {
            this.rememberOperation(id, "idle")
            this.queuePreheatRestore(id)
          } else this.rememberOperation(id, "checkDevice")
          this.patch(id, {
            temperature: status.temperature.value,
            battery: status.batteryPercent,
            charging: status.charging,
            full: status.full,
            machineState: status.stateCode,
            machineError: status.errorCode,
            receivedAtMs: performance.now(),
          })
        }
      })
    } else {
      const scale = new BlackMirrorDriver(transport, model as (typeof SCALE_MODELS)[number], {
        legacySensor: record.sensor,
      })
      driver = scale
      unsubscribe = scale.onEvent((event) => {
        if (!current()) return
        if (event.type === "connection" && !event.connected) disconnected()
        if (event.type === "ready" && event.ready && model === "OLD_DOUBLE") verified = true
        if (event.type === "response" && event.response.kind === "model") {
          verified =
            !!event.response.model && (!expectedModel || event.response.model === expectedModel)
          if (verified) this.patch(id, { model: event.response.model })
        }
        if (event.type === "response" && event.response.kind === "unit")
          this.patch(id, { unit: event.response.unit })
        if (event.type === "response" && event.response.kind === "battery")
          this.patch(id, { battery: Math.min(100, Math.max(0, event.response.percent)) })
        if (event.type === "response" && event.response.kind === "firmware")
          this.patch(id, { firmware: event.response.value })
        if (event.type === "measurement") {
          const sample = event.sample
          this.patch(id, {
            weightGrams: sample.weightGrams,
            flowGramsPerSecond: sample.flowGramsPerSecond,
            ...(model === "OLD_DOUBLE"
              ? {}
              : { timerSeconds: sample.measurement.timerSeconds, timerSource: "device" as const }),
            overloadRaw: sample.measurement.overloadRaw,
            unit: sample.measurement.unit,
            receivedAtMs: sample.receivedAtMonotonicMs,
          })
          this.autoStartScaleTimer(id, sample.weightGrams)
        }
      })
    }
    this.connections.set(id, { token, driver, unsubscribe })
    this.emit()
    let identified = false
    const onIdentified = () => {
      if (!current()) throw new SessionFailure("deviceUnavailable")
      if (driver instanceof BlackMirrorDriver && model === "OLD_DOUBLE") verified = true
      if (!verified) throw new SessionFailure("modelMismatch")
      const saved = this.state.devices
        .filter((device) => device.registered && device.id !== id)
        .map((device) =>
          this.saved(device.category === category ? { ...device, selected: false } : device),
        )
      try {
        this.store.save([
          ...saved,
          this.saved({ ...this.device(id)!, registered: true, selected: true }),
        ])
      } catch {
        throw new SessionFailure("storageFailed")
      }
      this.state.devices = this.state.devices.map((device) =>
        device.category === category && device.id !== id ? { ...device, selected: false } : device,
      )
      this.patch(id, {
        registered: true,
        selected: true,
        state: "ready",
        initializing: true,
        error: undefined,
      })
      this.reconnectAttempts.delete(id)
      const reconnectTimer = this.reconnectTimers.get(id)
      if (reconnectTimer) clearTimeout(reconnectTimer)
      this.reconnectTimers.delete(id)
      identified = true
    }
    const connect = async () => {
      await driver.connect()
      if (!current()) return
      this.patch(id, { state: "verifying" })
      const loading =
        driver instanceof HappyGoDriver
          ? driver.initialize({ detectModel: !expectedModel, syncClock: true, onIdentified })
          : driver.initialize({ detectModel: !expectedModel, onIdentified })
      this.backgroundReads.set(id, loading)
      try {
        await loading
        if (current()) {
          if (driver instanceof HappyGoDriver)
            this.patch(id, { clockSyncedAt: new Date().toISOString() })
          this.patch(id, { initializing: false, batteryCheckedAtMs: performance.now() })
          this.persistDisplayCache()
        }
      } finally {
        if (this.backgroundReads.get(id) === loading) this.backgroundReads.delete(id)
      }
    }
    try {
      try {
        await connect()
      } catch (error) {
        const reason = sessionErrorCode(error)
        if (
          identified ||
          this.disposed ||
          this.reconnecting.has(id) ||
          !RETRYABLE_CONNECT.has(reason)
        )
          throw error
        await driver.disconnect().catch(() => {})
        const scheduled = this.reconnectTimers.get(id)
        if (scheduled) clearTimeout(scheduled)
        this.reconnectTimers.delete(id)
        this.reconnectAttempts.delete(id)
        if (!current()) return
        this.patch(id, { ...emptyTelemetry, state: "connecting", error: undefined })
        await new Promise((resolve) => setTimeout(resolve, 2000))
        if (!current()) return
        await connect()
      }
      if (!verified) throw new SessionFailure("modelMismatch")
    } catch (error) {
      const reason = sessionErrorCode(error)
      unsubscribe()
      await driver.disconnect().catch(() => {})
      if (!current()) return
      this.patch(id, {
        ...emptyTelemetry,
        state: identified ? "disconnected" : "failed",
        error: reason,
      })
      this.persistDisplayCache()
      this.state.error = reason
      this.emit()
    }
  }
  private activeOperation() {
    return this.state.devices.find(
      (device) => device.category === "machine" && device.operation && device.operation !== "idle",
    )
  }
  private rememberOperation(
    id: string,
    operation: DeviceRecord["operation"],
    operationMode?: PcmMode,
  ) {
    const device = this.device(id)
    if (
      !device ||
      (device.operation === operation && (!operationMode || device.operationMode === operationMode))
    )
      return
    const patch = { operation, ...(operationMode ? { operationMode } : {}) }
    if (device.registered) {
      try {
        this.savePatch(id, patch)
      } catch {
        this.state.error = "storageFailed"
        this.patch(id, { ...patch, operation: "checkDevice" })
      }
    } else this.patch(id, patch)
  }
  private async machineCommand(id: string, action: (driver: HappyGoDriver) => Promise<void>) {
    if (this.pendingCommands.has(id) || this.changingCategories.has("machine"))
      throw new SessionFailure("categoryBusy")
    const driver = this.machine(id)
    this.pendingCommands.add(id)
    this.patch(id, { commandPending: true })
    try {
      await this.backgroundReads.get(id)
      if (this.machine(id) !== driver) throw new SessionFailure("deviceUnavailable")
      await action(driver)
    } finally {
      this.pendingCommands.delete(id)
      this.patch(id, { commandPending: false })
    }
  }
  async syncClock(id: string, date = new Date()) {
    if (this.automatic?.active) throw new SessionFailure("operationActive")
    const value = new Date(date.getTime())
    await this.machineCommand(id, async (driver) => {
      await driver.syncTime(value)
      this.patch(id, { clockSyncedAt: value.toISOString() })
    })
  }
  async setAppointment(id: string, appointment: Appointment) {
    if (this.automatic?.active) throw new SessionFailure("operationActive")
    const value = { ...appointment }
    commands.setAppointment("pcm", value)
    if (value.beepIndex > 3) throw new SessionFailure("invalidSetting")
    if (this.activeOperation() || this.automatic?.active)
      throw new SessionFailure("operationActive")
    await this.machineCommand(id, async (driver) => {
      if (this.activeOperation() || this.automatic?.active)
        throw new SessionFailure("operationActive")
      const date = new Date()
      await driver.syncTime(date)
      this.patch(id, { clockSyncedAt: date.toISOString() })
      await driver.setAppointment(value)
      const result = await driver.getAppointment()
      if (
        result.response.kind !== "appointment" ||
        (Object.keys(value) as (keyof Appointment)[]).some(
          (key) =>
            result.response.kind === "appointment" && result.response.value[key] !== value[key],
        )
      )
        throw new SessionFailure("invalidData")
    })
  }
  async refreshSettings(id: string) {
    if (this.automatic?.active) throw new SessionFailure("operationActive")
    await this.machineCommand(id, async (driver) => {
      await driver.getTemperatureSettings()
      await driver.getWorkParameters()
    })
  }
  async setWorkParameters(id: string, parameters: WorkParameters) {
    if (this.activeOperation() || this.automatic?.active || this.automaticRestore)
      throw new SessionFailure("operationActive")
    await this.writeWorkParameters(id, parameters)
  }
  /** Applies a recipe while the native automatic session is reserved. */
  private async writeWorkParameters(
    id: string,
    parameters: WorkParameters,
    allowAutomatic = false,
  ) {
    const value = { ...parameters }
    await this.machineCommand(id, async (driver) => {
      if (this.activeOperation() || (!allowAutomatic && this.automatic?.active))
        throw new SessionFailure("operationActive")
      const extraction = this.device(id)?.workParameters?.extraction
      if (
        extraction &&
        (value.extraction === undefined || (value.extraction - extraction.min) % 10 !== 0)
      )
        throw new SessionFailure("invalidSetting")
      await driver.setWorkParameters(value)
      const actual = this.device(id)?.workParameters
      if (
        !actual ||
        (Object.keys(value) as (keyof WorkParameters)[]).some(
          (key) => actual[key]?.value !== value[key],
        )
      )
        throw new SessionFailure("invalidData")
    })
  }
  async refreshMachine(id: string) {
    this.machine(id)
    await this.refreshBattery(id)
  }
  async refreshBattery(id: string) {
    await this.readTelemetry(id)
  }
  private async readTelemetry(id: string) {
    const record = this.device(id)
    const connection = this.connections.get(id)
    if (
      this.disposed ||
      this.automatic?.active ||
      (record && this.changingCategories.has(record.category)) ||
      this.pendingCommands.has(id) ||
      record?.state !== "ready" ||
      !connection
    )
      return
    const pending = this.backgroundReads.get(id)
    if (pending) return pending
    const read = (async () => {
      if (connection.driver instanceof HappyGoDriver) await connection.driver.getDeviceState()
      else if (record.model === "OLD_DOUBLE") await connection.driver.getDeviceInfo()
      else await connection.driver.getBattery()
      if (
        !this.disposed &&
        this.connections.get(id) === connection &&
        this.device(id)?.state === "ready" &&
        record.model !== "OLD_DOUBLE"
      )
        this.patch(id, { batteryCheckedAtMs: performance.now() })
    })()
      .catch(async (error) => {
        if (!this.disposed && this.connections.get(id) === connection) {
          connection.unsubscribe()
          this.connections.delete(id)
          const timer = this.reconnectTimers.get(id)
          if (timer) clearTimeout(timer)
          this.reconnectTimers.delete(id)
          this.clearLegacyTimer(id)
          this.scaleTimerEdges.delete(id)
          const current = this.device(id)
          if (current?.operation && current.operation !== "idle")
            this.rememberOperation(id, "checkDevice")
          this.patch(id, { ...emptyTelemetry, state: "disconnected", error: undefined })
          await connection.driver.disconnect().catch(() => {})
        }
        throw error
      })
      .finally(() => {
        if (this.backgroundReads.get(id) === read) this.backgroundReads.delete(id)
      })
    this.backgroundReads.set(id, read)
    return read
  }
  async startOperation(id: string, mode: PcmMode) {
    if (this.automatic?.active) throw new SessionFailure("operationActive")
    await this.startMachineOperation(id, mode)
  }
  private async startMachineOperation(id: string, mode: PcmMode) {
    if (!["hotExtraction", "hotWater", "onlyExtraction"].includes(mode))
      throw new SessionFailure("invalidSetting")
    if (this.activeOperation() || this.automaticRestore) throw new SessionFailure("operationActive")
    await this.machineCommand(id, async (driver) => {
      await driver.getDeviceState()
      if (this.activeOperation() || driver.status?.errorCode !== 0)
        throw new SessionFailure("operationActive")
      this.savePatch(id, { operation: "starting", operationMode: mode })
      try {
        await driver.setWork(true, mode)
        await this.confirmOperation(driver, mode, true)
      } catch (error) {
        this.rememberOperation(id, "checkDevice")
        throw error
      }
    })
  }
  async stopOperation(id: string) {
    if (this.automatic?.active && this.state.automaticExtraction?.machineId === id) {
      if (this.devSimulation) {
        this.stopDevSimulation("manual")
        return
      }
      return this.automatic.stop("manual")
    }
    await this.stopMachineOperation(id)
  }
  private async stopMachineOperation(id: string) {
    await this.machineCommand(id, async (driver) => {
      const mode = this.device(id)?.operationMode ?? "hotExtraction"
      this.rememberOperation(id, "stopping")
      try {
        await driver.setWork(false, mode)
      } catch (error) {
        // A missing stop receipt is not final: the firmware may publish the state late.
        // Keep the link and verify it read-only before reporting failure.
        if (!(error instanceof CommandTimeoutError)) {
          this.rememberOperation(id, "checkDevice")
          throw new SessionFailure("stopUnconfirmed")
        }
      }
      try {
        await this.confirmOperation(driver, mode, false)
      } catch {
        this.rememberOperation(id, "checkDevice")
        throw new SessionFailure("stopUnconfirmed")
      }
    })
  }
  private async confirmOperation(driver: HappyGoDriver, mode: PcmMode, enabled: boolean) {
    const expected = runningStates[mode]
    const deadline = performance.now() + 3000
    do {
      if (this.disposed) throw new SessionFailure("deviceUnavailable")
      await driver.getDeviceState()
      const status = driver.status
      if (status && status.errorCode === 0) {
        const confirmed = enabled
          ? status.stateCode === expected || status.stateCode === expected + 1
          : stoppedStates.has(status.stateCode)
        if (confirmed) return
      }
      if (status?.errorCode) break
      if (performance.now() >= deadline) break
      // Firmware can acknowledge work before publishing the new state. Only read
      // again; stop retries belong to setWork, not this confirmation loop.
      await new Promise((resolve) => setTimeout(resolve, 300))
    } while (performance.now() < deadline)
    throw new SessionFailure(enabled ? "operationUnconfirmed" : "stopUnconfirmed")
  }
  private saved({
    id,
    name,
    model,
    category,
    presets,
    temperatureUnit,
    preheatTemperature,
    selected,
    sensor,
    operation,
    operationMode,
    timerMode,
    lastKnown,
  }: DeviceRecord): SavedDevice {
    return {
      id,
      name,
      model,
      category,
      presets,
      temperatureUnit,
      preheatTemperature,
      selected,
      sensor,
      operation,
      operationMode,
      timerMode,
      lastKnown,
    }
  }
  private savePatch(id: string, patch: Partial<DeviceRecord>) {
    const updated = this.state.devices.map((device) => {
      if (device.id !== id) return device
      const lastKnown = updateLastKnown(device.lastKnown, patch)
      return { ...device, ...patch, lastKnown }
    })
    try {
      this.store.save(
        updated.filter((device) => device.registered).map((device) => this.saved(device)),
      )
    } catch {
      throw new SessionFailure("storageFailed")
    }
    this.state.devices = updated
    this.emit()
  }
  private machine(id: string) {
    const driver = this.connections.get(id)?.driver
    if (!(driver instanceof HappyGoDriver) || this.device(id)?.state !== "ready")
      throw new SessionFailure("deviceUnavailable")
    return driver
  }
  async setTemperature(id: string, value: number, unit: TemperatureUnit) {
    if (this.activeOperation() || this.automatic?.active || this.automaticRestore)
      throw new SessionFailure("operationActive")
    await this.writeTemperature(id, value, unit)
  }
  private async writeTemperature(
    id: string,
    value: number,
    unit: TemperatureUnit,
    allowAutomatic = false,
  ) {
    await this.machineCommand(id, async (driver) => {
      if (this.activeOperation() || (!allowAutomatic && this.automatic?.active))
        throw new SessionFailure("operationActive")
      const receipt = await driver.setTemperature(value, unit)
      if (receipt.response.kind !== "temperatureSettings") await driver.getTemperatureSettings()
      const actual = this.device(id)?.temperatureSettings?.presetWire
      if (actual == null || !temperatureMatchesWire(actual, value, unit))
        throw new SessionFailure("invalidData")
    })
  }
  /**
   * Backs up the current target and extraction settings, runs one heated-extraction
   * cycle at the chosen preheat temperature, then restores both from the completion
   * (or manual stop) status.
   */
  async startPreheat(id: string, value: number, unit: TemperatureUnit) {
    if (this.activeOperation() || this.automatic?.active || this.automaticRestore)
      throw new SessionFailure("operationActive")
    const device = this.device(id)
    const bounds = device?.temperatureSettings
    const work = device?.workParameters
    if (
      !device ||
      device.category !== "machine" ||
      !device.registered ||
      device.state !== "ready" ||
      !bounds ||
      !work
    )
      throw new SessionFailure("deviceUnavailable")
    const range = temperatureRange(bounds.minWire, bounds.maxWire, unit)
    if (!Number.isFinite(value) || value < range.min || value > range.max)
      throw new SessionFailure("invalidSetting")
    const parameters: WorkParameters = {
      pressure: PREHEAT_PARAMETERS.pressure,
      soaking: PREHEAT_PARAMETERS.soaking,
      standstill: PREHEAT_PARAMETERS.standstill,
      ...(work.extraction ? { extraction: PREHEAT_PARAMETERS.extraction } : {}),
    }
    validatePresetParameters(device, parameters)
    if (this.preheats.has(id)) throw new SessionFailure("operationActive")
    const backup: {
      attempts: number
      parameters: WorkParameters
      phase: "starting" | "running"
      wire: number
    } = {
      attempts: 0,
      parameters: workParametersFrom(work),
      phase: "starting",
      wire: bounds.presetWire,
    }
    this.preheats.set(id, backup)
    try {
      await this.setWorkParameters(id, parameters)
      await this.setTemperature(id, value, unit)
      this.savePatch(id, {
        preheatFailed: false,
        preheatTemperature: { value, unit },
        preheating: true,
      })
      await this.startOperation(id, "hotExtraction")
      backup.phase = "running"
      const machineState = this.device(id)?.machineState
      if (machineState != null && stoppedStates.has(machineState)) this.queuePreheatRestore(id)
    } catch (error) {
      // A start may have reached the machine even when confirmation failed, so
      // only restore immediately when no operation is still in progress.
      if (this.activeOperation()) {
        backup.phase = "running"
        this.queuePreheatRestore(id)
      } else await this.restorePreheat(id)
      throw error
    }
  }
  private queuePreheatRestore(id: string, delay = 250) {
    const backup = this.preheats.get(id)
    if (!backup || backup.phase !== "running" || this.preheatTimers.has(id)) return
    const timer = setTimeout(() => {
      this.preheatTimers.delete(id)
      void this.restorePreheat(id)
    }, delay)
    this.preheatTimers.set(id, timer)
  }
  private async restorePreheat(id: string) {
    const backup = this.preheats.get(id)
    if (!backup) return
    const device = this.device(id)
    if (!device || device.state !== "ready") return
    if (device.operation !== "idle") return
    if (this.activeOperation()) {
      this.queuePreheatRestore(id, 1000)
      return
    }
    if (this.pendingCommands.has(id)) {
      this.queuePreheatRestore(id)
      return
    }
    this.preheats.delete(id)
    try {
      // The original wire value is always Fahrenheit, so this restores the
      // exact target and extraction settings the machine reported before preheat.
      await this.setWorkParameters(id, backup.parameters)
      await this.setTemperature(id, backup.wire, "fahrenheit")
      this.patch(id, { preheating: false, preheatFailed: false })
    } catch (error) {
      backup.attempts += 1
      if (backup.attempts < 3) {
        this.preheats.set(id, backup)
        this.queuePreheatRestore(id, 1000)
      } else {
        this.patch(id, { preheating: false, preheatFailed: true })
        this.state.error = sessionErrorCode(error)
        this.emit()
      }
    }
  }
  private queueAutomaticRestore(delay = 250) {
    if (!this.automaticRestore || this.automaticRestoreTimer) return
    this.automaticRestoreTimer = setTimeout(() => {
      this.automaticRestoreTimer = undefined
      void this.restoreAutomaticSettings()
    }, delay)
  }
  private retryAutomaticRestore(
    backup: {
      machineId: string
      wire: number
      unit: TemperatureUnit
      parameters: WorkParameters
      attempts: number
    },
    error: SessionErrorCode,
  ) {
    backup.attempts += 1
    if (backup.attempts < 3) {
      this.automaticRestore = backup
      this.queueAutomaticRestore(1000)
      return
    }
    this.automaticRestore = undefined
    this.state.error = error
    this.emit()
  }
  private async restoreAutomaticSettings() {
    const backup = this.automaticRestore
    if (!backup) return
    const device = this.device(backup.machineId)
    if (!device || device.state !== "ready") {
      this.retryAutomaticRestore(backup, "deviceUnavailable")
      return
    }
    if (
      device.operation !== "idle" ||
      this.activeOperation() ||
      this.automatic?.active ||
      this.preheats.has(backup.machineId) ||
      this.pendingCommands.has(backup.machineId)
    ) {
      this.queueAutomaticRestore(1000)
      return
    }
    this.automaticRestore = undefined
    try {
      // Restore the exact Fahrenheit wire target plus every extraction setting
      // the temporary preset replaced, and only then return the display unit.
      await this.writeWorkParameters(backup.machineId, backup.parameters)
      await this.writeTemperature(backup.machineId, backup.wire, "fahrenheit")
      this.savePatch(backup.machineId, { temperatureUnit: backup.unit })
    } catch (error) {
      this.retryAutomaticRestore(backup, sessionErrorCode(error))
    }
  }
  /** Applies a preset only for the automatic shot; its caller restores it afterward. */
  private async applyAutomaticRecipe(machine: DeviceRecord, preset: ExtractionProfile) {
    const bounds = machine.temperatureSettings
    const work = machine.workParameters
    if (!bounds || !work) throw new SessionFailure("deviceUnavailable")
    const parameters = { ...preset.parameters }
    validatePresetParameters(machine, parameters)
    const value = preset.unit === "fahrenheit" ? preset.wire : Math.round((preset.wire - 32) / 1.8)
    const range = temperatureRange(bounds.minWire, bounds.maxWire, preset.unit)
    if (value < range.min || value > range.max) throw new SessionFailure("invalidSetting")
    this.automaticRestore = {
      attempts: 0,
      machineId: machine.id,
      parameters: workParametersFrom(work),
      unit: machine.temperatureUnit ?? "celsius",
      wire: bounds.presetWire,
    }
    await this.writeWorkParameters(machine.id, parameters, true)
    await this.writeTemperature(machine.id, value, preset.unit, true)
    if (machine.temperatureUnit !== preset.unit)
      this.savePatch(machine.id, { temperatureUnit: preset.unit })
  }
  async setTemperatureUnit(id: string, unit: TemperatureUnit) {
    if (!this.device(id)?.registered || !["celsius", "fahrenheit"].includes(unit))
      throw new SessionFailure("invalidData")
    this.savePatch(id, { temperatureUnit: unit })
  }
  async savePreset(id: string, name: string, value: number, unit: TemperatureUnit) {
    const device = this.device(id)
    const bounds = device?.temperatureSettings
    const wire = temperatureToWire(value, unit)
    const range = bounds && temperatureRange(bounds.minWire, bounds.maxWire, unit)
    if (
      !device?.registered ||
      !bounds ||
      !range ||
      !name.trim() ||
      value < range.min ||
      value > range.max
    )
      throw new SessionFailure("invalidData")
    const work = device.workParameters
    if (!work || device.initializing || device.commandPending)
      throw new SessionFailure("deviceUnavailable")
    const parameters: WorkParameters = {
      pressure: work.pressure.value,
      soaking: work.soaking.value,
      standstill: work.standstill.value,
      ...(work.extraction ? { extraction: work.extraction.value } : {}),
    }
    validatePresetParameters(device, parameters)
    this.savePatch(id, {
      presets: [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
          createdAt: new Date().toISOString(),
          name: name.trim(),
          wire,
          unit,
          parameters,
        },
        ...(device.presets ?? []),
      ],
    })
  }
  async applyPreset(id: string, presetId: string) {
    if (this.activeOperation() || this.automatic?.active || this.automaticRestore)
      throw new SessionFailure("operationActive")
    const preset = this.device(id)?.presets?.find((item) => item.id === presetId)
    if (!isMachinePreset(preset)) throw new SessionFailure("invalidSetting")
    const snapshot = { ...preset, parameters: { ...preset.parameters } }
    await this.machineCommand(id, async (driver) => {
      if (this.activeOperation() || this.automatic?.active)
        throw new SessionFailure("operationActive")
      const device = this.device(id)!
      const bounds = device.temperatureSettings
      if (!bounds || device.initializing) throw new SessionFailure("deviceUnavailable")
      const value =
        snapshot.unit === "fahrenheit" ? snapshot.wire : Math.round((snapshot.wire - 32) / 1.8)
      const range = temperatureRange(bounds.minWire, bounds.maxWire, snapshot.unit)
      // Validate the complete snapshot before sending the first machine mutation.
      if (value < range.min || value > range.max) throw new SessionFailure("invalidSetting")
      validatePresetParameters(device, snapshot.parameters)
      const receipt = await driver.setTemperature(value, snapshot.unit)
      if (receipt.response.kind !== "temperatureSettings") await driver.getTemperatureSettings()
      const actualTemperature = this.device(id)?.temperatureSettings?.presetWire
      if (
        actualTemperature == null ||
        !temperatureMatchesWire(actualTemperature, value, snapshot.unit)
      )
        throw new SessionFailure("invalidData")
      if (this.activeOperation() || this.automatic?.active)
        throw new SessionFailure("operationActive")
      validatePresetParameters(this.device(id)!, snapshot.parameters)
      await driver.setWorkParameters(snapshot.parameters)
      const actual = this.device(id)?.workParameters
      if (
        !actual ||
        (Object.keys(snapshot.parameters) as (keyof WorkParameters)[]).some(
          (key) => actual[key]?.value !== snapshot.parameters[key],
        )
      )
        throw new SessionFailure("invalidData")
      this.savePatch(id, { temperatureUnit: snapshot.unit })
    })
  }
  async removePreset(id: string, presetId: string) {
    if (!this.device(id)?.registered) throw new SessionFailure("deviceUnavailable")
    this.savePatch(id, {
      presets: (this.device(id)?.presets ?? []).filter((preset) => preset.id !== presetId),
    })
  }
  private async disconnect(id: string, selected = false) {
    this.checkAutomaticLink(id)
    this.persistDisplayCache()
    const connection = this.connections.get(id)
    connection?.unsubscribe()
    this.connections.delete(id)
    this.backgroundReads.delete(id)
    this.clearLegacyTimer(id)
    this.scaleTimerEdges.delete(id)
    this.patch(id, { ...emptyTelemetry, selected, state: "disconnected", error: undefined })
    await connection?.driver.disconnect()
  }
  async disconnectDevice(id: string) {
    if (this.automatic?.active) throw new SessionFailure("operationActive")
    const device = this.device(id)
    if (!device?.registered) throw new SessionFailure("deviceUnavailable")
    if (this.activeOperation() || this.automatic?.active)
      throw new SessionFailure("operationActive")
    if (this.changingCategories.has(device.category) || this.categoryHasCommand(device.category))
      throw new SessionFailure("categoryBusy")
    this.changingCategories.add(device.category)
    this.manuallyDisconnected.add(id)
    const timer = this.reconnectTimers.get(id)
    if (timer) clearTimeout(timer)
    this.reconnectTimers.delete(id)
    this.reconnectAttempts.delete(id)
    try {
      await this.disconnect(id, !!device.selected)
    } finally {
      this.changingCategories.delete(device.category)
    }
  }
  async selectDevice(id: string, model?: DeviceModel) {
    if (this.automatic?.active) throw new SessionFailure("operationActive")
    const locked = this.activeOperation()
    if (locked && locked.id !== id && !this.device(id)?.selected)
      throw new SessionFailure("operationActive")
    const selected =
      model ??
      this.device(id)?.model ??
      this.state.candidates.find((candidate) => candidate.id === id)?.models[0]
    if (!selected) throw new SessionFailure("deviceUnavailable")
    const category = MACHINE_MODELS.includes(selected as (typeof MACHINE_MODELS)[number])
      ? "machine"
      : "scale"
    if (this.changingCategories.has(category) || this.categoryHasCommand(category))
      throw new SessionFailure("categoryBusy")
    this.changingCategories.add(category)
    try {
      for (const device of this.state.devices) {
        if (device.category === category && device.id !== id && this.connections.has(device.id))
          await this.disconnect(device.id)
      }
      if (this.device(id)?.state !== "ready") await this.register(id, model)
    } finally {
      this.changingCategories.delete(category)
    }
  }
  async unregister(id: string) {
    if (this.automatic?.active) throw new SessionFailure("operationActive")
    if (this.activeOperation() || this.automatic?.active)
      throw new SessionFailure("operationActive")
    const category = this.device(id)?.category
    if (!category) throw new SessionFailure("deviceUnavailable")
    if (this.changingCategories.has(category) || this.categoryHasCommand(category))
      throw new SessionFailure("categoryBusy")
    this.changingCategories.add(category)
    try {
      await this.disconnect(id)
      const remaining = this.state.devices.filter((device) => device.id !== id)
      try {
        this.store.save(
          remaining.filter((device) => device.registered).map((device) => this.saved(device)),
        )
      } catch {
        throw new SessionFailure("storageFailed")
      }
      this.manuallyDisconnected.delete(id)
      this.state.devices = remaining
      this.clearPreheat(id)
      this.emit()
    } finally {
      this.changingCategories.delete(category)
    }
  }
  async selectSensor(id: string, sensor: "total" | "down" | "up") {
    if (this.automatic?.active) throw new SessionFailure("operationActive")
    const driver = this.connections.get(id)?.driver
    if (!(driver instanceof BlackMirrorDriver) || this.device(id)?.state !== "ready")
      throw new SessionFailure("deviceUnavailable")
    if (driver.model.id !== "OLD_DOUBLE" || !["total", "down", "up"].includes(sensor))
      throw new SessionFailure("invalidSetting")
    this.savePatch(id, { sensor, weightGrams: null })
    driver.selectLegacySensor(sensor)
  }
  async setScaleTimerMode(id: string, enabled: boolean) {
    if (this.automatic?.active) throw new SessionFailure("operationActive")
    const device = this.device(id)
    if (!device?.registered || device.category !== "scale")
      throw new SessionFailure("invalidSetting")
    this.savePatch(id, { timerMode: enabled })
    const edge = this.scaleTimerEdges.get(id) ?? {
      weight: device.weightGrams ?? null,
      starting: false,
    }
    edge.weight = device.weightGrams ?? null
    this.scaleTimerEdges.set(id, edge)
  }
  async scaleAction(id: string, action: "tare" | "startTimer" | "pauseTimer" | "resetTimer") {
    if (this.automatic?.active) throw new SessionFailure("operationActive")
    const driver = this.connections.get(id)?.driver
    if (!(driver instanceof BlackMirrorDriver) || this.device(id)?.state !== "ready")
      throw new SessionFailure("deviceUnavailable")
    await driver[action]()
    if (action === "tare") {
      const edge = this.scaleTimerEdges.get(id)
      if (edge) edge.weight = 0
      return
    }
    if (this.device(id)?.model === "OLD_DOUBLE") {
      const timer = this.legacyTimers.get(id) ?? { elapsed: 0 }
      if (timer.started != null) timer.elapsed += (performance.now() - timer.started) / 1000
      if (timer.tick) clearInterval(timer.tick)
      timer.started = undefined
      if (action === "resetTimer") timer.elapsed = 0
      if (action === "startTimer") {
        timer.started = performance.now()
        timer.tick = setInterval(
          () =>
            this.patch(id, {
              timerSource: "app",
              timerSeconds: timer.elapsed + (performance.now() - timer.started!) / 1000,
            }),
          250,
        )
      }
      this.legacyTimers.set(id, timer)
      this.patch(id, {
        timerSource: "app",
        timerSeconds: timer.elapsed,
        timerRunning: action === "startTimer",
        timerPaused: action === "pauseTimer",
      })
      return
    }
    this.patch(id, {
      timerSource: "device",
      ...(action === "resetTimer" ? { timerSeconds: 0 } : {}),
      timerRunning: action === "startTimer",
      timerPaused: action === "pauseTimer",
    })
  }
  private clearLegacyTimer(id: string) {
    const timer = this.legacyTimers.get(id)
    if (timer?.tick) clearInterval(timer.tick)
    this.legacyTimers.delete(id)
  }
  private autoStartScaleTimer(id: string, weight: number | null) {
    if (this.automatic?.active) return
    const edge = this.scaleTimerEdges.get(id) ?? { weight: null, starting: false }
    const previous = edge.weight
    edge.weight = weight
    this.scaleTimerEdges.set(id, edge)
    const device = this.device(id)
    if (
      !device?.timerMode ||
      device.timerRunning ||
      device.timerPaused ||
      edge.starting ||
      weight == null ||
      weight <= 0 ||
      previous == null ||
      previous > 0
    )
      return
    edge.starting = true
    void this.scaleAction(id, "startTimer")
      .catch((error) => {
        this.state.error = sessionErrorCode(error)
        this.emit()
      })
      .finally(() => {
        edge.starting = false
      })
  }
  private clearPreheat(id: string) {
    const timer = this.preheatTimers.get(id)
    if (timer) clearTimeout(timer)
    this.preheatTimers.delete(id)
    this.preheats.delete(id)
  }
  async dispose() {
    if (this.devSimulation) this.stopDevSimulation("background")
    else await this.automatic?.stop("background")
    this.persistDisplayCache()
    this.disposed = true
    if (this.devSimulation?.timer) clearTimeout(this.devSimulation.timer)
    this.devSimulation = undefined
    this.devSequence += 1
    for (const timer of this.reconnectTimers.values()) clearTimeout(timer)
    this.reconnectTimers.clear()
    for (const timer of this.preheatTimers.values()) clearTimeout(timer)
    this.preheatTimers.clear()
    this.preheats.clear()
    if (this.automaticRestoreTimer) clearTimeout(this.automaticRestoreTimer)
    this.automaticRestoreTimer = undefined
    for (const id of this.legacyTimers.keys()) this.clearLegacyTimer(id)
    this.scaleTimerEdges.clear()
    this.nativeSubscription.remove()
    this.listeners.clear()
    await this.native.stopScan()
    await Promise.all(
      [...this.connections.values()].map(async (connection) => {
        connection.unsubscribe()
        await connection.driver.disconnect()
      }),
    )
    this.connections.clear()
  }
}
