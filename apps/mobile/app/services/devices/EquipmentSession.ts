import { BlackMirrorDriver, type LegacySensor } from "@espr/blackmirror-ble"
import { BookooDriver, type ScaleModelId as BookooModelId } from "@espr/bookoo-ble"
import { FelicitaDriver, type ScaleModelId as FelicitaModelId } from "@espr/felicita-ble"
import {
  HappyGoDriver,
  isStoppedState,
  modeForStateCode,
  systemClock,
  temperatureFromWire,
  type DriverClock,
  type TemperatureUnit,
  type PcmMode,
  type WorkParameters,
  type Appointment,
} from "@espr/happygo-ble"

import type {
  Candidate,
  DeviceModel,
  DeviceRecord,
  DeviceSession,
  SessionSnapshot,
} from "@/services/devices/types"
import { MACHINE_MODELS, SCALE_MODELS } from "@/services/devices/types"

import { AutomaticProfileStore } from "./AutomaticProfileStore"
import { DevExtractionSimulator } from "./DevExtractionSimulator"
import {
  isBlackMirrorScaleModel,
  isBookooModel,
  isFelicitaModel,
  scaleRequiresBond,
  type BlackMirrorScaleModelId,
} from "./deviceModels"
import { profileFromCurrent } from "./deviceProfile"
import { gattForDevice, modelsForDiscovery } from "./discovery"
import { restoreLastKnown, updateLastKnown } from "./lastKnownValues"
import { MachineCommandRunner } from "./MachineCommandRunner"
import { isStoredMachinePreset } from "./machinePresets"
import { NativeTransport } from "./NativeTransport"
import type { BleEvent, NativeBle, LinkOptions } from "../../../modules/device-session/NativeBle"
import { machineExtractionContext } from "../extraction/machineContext"
import { NativeExtractionController } from "../extraction/NativeExtractionController"
import { modelKey } from "../extraction/types"
import type {
  ExtractionProfile,
  ExtractionRecord,
  ExtractionStore,
  ExtractionSummary,
  ModelRebuildResult,
  StartExtractionRequest,
} from "../extraction/types"
import {
  SessionFailure,
  sessionErrorCode,
  nativeErrorCode,
  type SessionErrorCode,
} from "../SessionFailure"

export type SavedDevice = Pick<
  DeviceRecord,
  | "id"
  | "name"
  | "model"
  | "category"
  | "presets"
  | "temperatureUnit"
  | "preheatTemperature"
  | "preheatExtraction"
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
  /** Time and timer source shared with the drivers; defaults to the host clock. */
  clock?: DriverClock
  /** Test/benchmark overrides applied after the production driver defaults. */
  driverOptions?: {
    timeoutMs?: number
    minWriteGapMs?: number
    queryAttempts?: number
    queryTimeoutMs?: number
    retryDelayMs?: number
    initializePauseMs?: number
  }
}
type ScaleDriver = BlackMirrorDriver | BookooDriver | FelicitaDriver
type Connection = {
  token: string
  driver: HappyGoDriver | ScaleDriver
  unsubscribe: () => void
}
const models: readonly string[] = [...MACHINE_MODELS, ...SCALE_MODELS]
const STREAM_FRESHNESS_MS = 5000
const appTimerModel = (model: DeviceModel) => model === "OLD_DOUBLE" || isFelicitaModel(model)
/** Per-device MTU from the original apps. Both families negotiate MTU before CCCD on Android:
 *  the PCM drops responses when MTU is requested after notifications are registered. */
const MACHINE_LINK: LinkOptions = { mtu: 210, settleMs: 300 }
const SCALE_LINK: LinkOptions = { mtu: 247, settleMs: 0 }
/** A heated shot must not start while residual heat is still above its recipe target. */
const AUTOMATIC_COOLDOWN_POLL_MS = 500
const AUTOMATIC_COOLDOWN_LIMIT_MS = 10 * 60_000
/** A first native open can fail while the previous process's link is being torn down. One hidden
 *  retry keeps the device in "connecting" instead of surfacing a failed first attempt. */
const RETRYABLE_CONNECT: ReadonlySet<SessionErrorCode> = new Set([
  "connectionFailed",
  "timeout",
  "gattUnavailable",
])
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

/** Identity verification publishes a registered connection; remaining queries hydrate its display. */
export class EquipmentSession implements DeviceSession {
  private foreground = true
  private readonly automatic: NativeExtractionController
  private readonly dev: DevExtractionSimulator
  private readonly profiles: AutomaticProfileStore
  private readonly machineCommands: MachineCommandRunner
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
  private readonly reconnectLoop = new Set<string>()
  private readonly handshakeTokens = new Map<string, string>()
  private cacheDirty = false
  private cacheTimer?: ReturnType<typeof setTimeout>
  private disposed = false
  private readonly listeners = new Set<(state: SessionSnapshot) => void>()
  private readonly connections = new Map<string, Connection>()
  private readonly clock: DriverClock
  private readonly nativeSubscription: { remove(): void }
  constructor(
    private readonly native: NativeBle,
    private readonly store: RegistrationStore,
    private readonly extractionStore?: ExtractionStore,
    private readonly options: EquipmentSessionOptions = {},
  ) {
    this.state.devMode = options.devMode === true
    this.clock = options.clock ?? systemClock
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
          presets: (Array.isArray(record.presets)
            ? record.presets.filter(isStoredMachinePreset)
            : []
          )
            .map((preset, index) => ({
              ...preset,
              id: preset.id || `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
              // Older snapshots were appended in save order without timestamps.
              createdAt:
                preset.createdAt && Number.isFinite(Date.parse(preset.createdAt))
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
    this.automatic = new NativeExtractionController(
      native,
      (summary, samples) => {
        this.state.automaticExtraction = summary
        this.state.automaticExtractionSamples = samples
        if (summary.phase === "completed" || summary.phase === "fault")
          this.machineCommands.queueAutomaticRestore()
        this.emit()
      },
      this.extractionStore,
    )
    this.dev = new DevExtractionSimulator({
      automatic: this.automatic,
      extractionStore: this.extractionStore,
      devSimulationSpeed: this.options.devSimulationSpeed,
      isAlive: () => !this.disposed && this.foreground,
      awaitBackgroundReads: async () => {
        await Promise.all([...this.backgroundReads.values()])
      },
      selectedMachine: () => this.selectedDevice("machine"),
      device: (id) => this.device(id),
      saveAutomaticProfile: (id, profile) =>
        this.savePatch(id, { automaticExtractionProfile: profile }),
      restoreAutomaticSettings: () => this.machineCommands.restoreAutomaticSettings(),
      reportStorageFailure: () => {
        this.state.error = "storageFailed"
        this.emit()
      },
    })
    this.profiles = new AutomaticProfileStore({
      activeOperation: () => !!this.activeOperation(),
      automaticActive: () => !!this.automatic?.active,
      automaticRestoreActive: () => this.machineCommands.restoring,
      device: (id) => this.device(id),
      saveProfile: (id, profile) => this.savePatch(id, { automaticExtractionProfile: profile }),
    })
    this.machineCommands = new MachineCommandRunner({
      device: (id) => this.device(id),
      patch: (id, patch) => this.patch(id, patch),
      savePatch: (id, patch) => this.savePatch(id, patch),
      activeOperation: () => this.activeOperation(),
      rememberOperation: (id, operation, mode) => this.rememberOperation(id, operation, mode),
      machineCommand: (id, action) => this.machineCommand(id, action),
      automaticActive: () => !!this.automatic?.active,
      busy: (id) => this.pendingCommands.has(id),
      refreshState: (id) => this.readTelemetry(id),
      disposed: () => this.disposed,
      error: (code) => {
        this.state.error = code
        this.emit()
      },
    })
    this.nativeSubscription = native.addListener("onEvent", (event) => this.onNative(event))
  }
  getExtractionHistory(): Promise<ExtractionSummary[]> {
    return this.automatic.history()
  }
  getExtractionRecord(id: string): Promise<ExtractionRecord | undefined> {
    return this.automatic.record(id)
  }
  setExtractionLearningInclusion(id: string, included: boolean): Promise<ExtractionRecord> {
    return this.automatic.setLearningInclusion(id, included)
  }
  saveFailedExtractionRecord(id: string): Promise<void> {
    return this.automatic.saveFailed(id)
  }
  async deleteExtractionRecord(id: string): Promise<void> {
    await this.automatic.delete(id)
    if (this.state.automaticExtraction?.id !== id) return
    this.state.automaticExtraction = undefined
    this.state.automaticExtractionSamples = undefined
    this.emit()
  }
  retrainExtractionModels(): Promise<ModelRebuildResult> {
    return this.automatic.retrain()
  }
  /**
   * Residual heat above the recipe target would make a combined hot-extraction command start
   * pumping at once. Poll fresh status until the measured temperature is at or below the target,
   * and abort if the app leaves the foreground or the selected link changes.
   */
  private async waitForAutomaticCooldown(id: string, wire: number, connection: Connection) {
    const target = temperatureFromWire(wire, "celsius")
    const deadline = performance.now() + AUTOMATIC_COOLDOWN_LIMIT_MS
    for (;;) {
      if (!this.foreground || this.disposed || this.connections.get(id) !== connection)
        throw new SessionFailure("deviceUnavailable")
      await this.machineCommand(id, async (driver) => {
        await driver.getDeviceState()
      })
      if (this.activeOperation()) throw new SessionFailure("operationActive")
      const device = this.device(id)
      if (!device || device.state !== "ready") throw new SessionFailure("deviceUnavailable")
      const temperature = device.temperature
      if (temperature == null || !Number.isFinite(temperature))
        throw new SessionFailure("invalidData")
      if (temperature <= target) return
      if (performance.now() >= deadline) throw new SessionFailure("timeout")
      await this.clock.sleep(AUTOMATIC_COOLDOWN_POLL_MS)
    }
  }
  async startAutomaticExtraction(config: StartExtractionRequest) {
    if (this.disposed || !this.foreground) throw new SessionFailure("deviceUnavailable")
    if (this.automatic?.active || this.machineCommands.restoring || this.dev.active)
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
    const selectedMachine = this.selectedDevice("machine")
    const machineReady =
      !!selectedMachine &&
      selectedMachine.id === config.machineId &&
      selectedMachine.state === "ready" &&
      !selectedMachine.initializing &&
      !selectedMachine.commandPending &&
      selectedMachine.operation === "idle" &&
      !this.activeOperation()
    const selectedScale = this.selectedDevice("scale")
    const scaleReady =
      !!selectedScale &&
      selectedScale.id === config.scaleId &&
      selectedScale.state === "ready" &&
      !selectedScale.initializing &&
      !selectedScale.commandPending
    if (this.options.devMode && (!machineReady || !scaleReady)) {
      await this.dev.start(config, baseConfig)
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
    if (!machineConnection || !scaleConnection) throw new SessionFailure("deviceUnavailable")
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
        await this.machineCommands.applyAutomaticRecipe(current, recipe)
        if (!stored) this.savePatch(current.id, { automaticExtractionProfile: recipe })
        if (baseConfig.mode === "hotExtraction")
          await this.waitForAutomaticCooldown(current.id, recipe.wire, machineConnection)
        const verified = checkAvailable()
        const bound = this.device(verified.machine.id) ?? verified.machine
        // Bind actual connected identities, never caller-provided model metadata.
        const actual = {
          ...baseConfig,
          machineModel: verified.machine.model,
          scaleModel: verified.scale.model,
          machineFirmware: verified.machine.firmware,
          scaleFirmware: verified.scale.firmware,
          sensor: verified.scale.sensor,
          machineContext: machineExtractionContext(bound, performance.now()),
          preinfusion: bound.workParameters
            ? {
                enabled: bound.workParameters.soaking.value > 0,
                timeSeconds: bound.workParameters.soaking.value,
                waitSeconds: bound.workParameters.standstill.value,
              }
            : undefined,
        }
        const machineToken = this.connections.get(verified.machine.id)?.token
        const scaleToken = this.connections.get(verified.scale.id)?.token
        if (
          !machineToken ||
          !scaleToken ||
          (!verified.scale.unit && verified.scale.model !== "OLD_DOUBLE")
        )
          throw new SessionFailure("deviceUnavailable")
        const key = modelKey(actual)
        return {
          ...actual,
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
          startedAt: new Date().toISOString(),
          machineToken,
          scaleToken,
          unit: verified.scale.unit ?? "g",
          modelKey: key,
          model: this.extractionStore?.loadModel(key),
        }
      })
    } catch (error) {
      await this.machineCommands.restoreAutomaticSettings().catch(() => {})
      throw error
    }
  }

  async selectAutomaticExtractionPreset(id: string, presetId: string) {
    this.profiles.select(id, presetId)
  }

  async setAutomaticExtractionProfile(id: string, profile: ExtractionProfile) {
    this.profiles.set(id, profile)
  }

  async ensureAutomaticExtractionProfile(id: string) {
    this.profiles.ensure(id)
  }

  async stopAutomaticExtraction() {
    if (this.dev.active) {
      this.dev.stop("manual")
      return
    }
    await this.automatic?.stop("manual")
  }
  async suspendAutomaticExtraction() {
    this.foreground = false
    if (this.dev.active) {
      this.dev.stop("background")
      return
    }
    await this.automatic?.stop("background")
  }
  private stopAutomaticOnLinkLoss(id: string) {
    const shot = this.state.automaticExtraction
    if (this.dev.active) return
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
        this.cacheTimer ??= this.clock.setTimeout(() => this.persistDisplayCache(), 1000)
      }
      this.emit()
    }
  }
  private persistDisplayCache() {
    if (this.cacheTimer) this.clock.clearTimeout(this.cacheTimer)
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
  addListener(listener: (state: SessionSnapshot) => void) {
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
            else await this.probeTelemetry(selected.id, connection, selected.model)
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
        if (timer) this.clock.clearTimeout(timer)
        this.reconnectTimers.delete(selected.id)
        this.reconnectAttempts.delete(selected.id)
        this.reconnectLoop.delete(selected.id)
        this.backgroundReads.delete(selected.id)
        if (selected.operation && selected.operation !== "idle")
          this.rememberOperation(selected.id, "checkDevice")
        this.patch(selected.id, { ...emptyTelemetry, state: "disconnected", error: undefined })
        try {
          await this.register(selected.id)
        } catch (error) {
          this.state.error = sessionErrorCode(error)
          this.emit()
        }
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
      if (selected.state === "ready") {
        try {
          await this.refreshBattery(selected.id)
        } catch {
          // The failed read keeps its bounded reconnect loop silent until final failure.
        }
        continue
      }
      if (["failed", "disconnected"].includes(selected.state)) {
        try {
          await this.selectDevice(selected.id)
        } catch (error) {
          this.state.error = sessionErrorCode(error)
          this.emit()
        }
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
    if (
      !record?.registered ||
      this.manuallyDisconnected.has(id) ||
      this.selectedDevice(record.category)?.id !== id
    )
      return false
    if (["failed", "disconnected"].includes(record.state)) return true
    return ["connecting", "verifying"].includes(record.state) && this.reconnectLoop.has(id)
  }
  private autoReconnectTarget(id: string) {
    const record = this.device(id)
    return (
      !!record?.registered &&
      !this.manuallyDisconnected.has(id) &&
      this.selectedDevice(record.category)?.id === id
    )
  }
  private scheduleReconnect(id: string) {
    const attempts = this.reconnectAttempts.get(id) ?? 0
    if (this.disposed || !this.reconnectable(id) || attempts >= 3 || this.reconnectTimers.has(id))
      return
    this.reconnectTimers.set(
      id,
      this.clock.setTimeout(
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
    } catch (error) {
      if ((this.reconnectAttempts.get(id) ?? 0) >= 3) {
        const reason = sessionErrorCode(error)
        if (["connecting", "verifying"].includes(this.device(id)?.state ?? ""))
          this.patch(id, { ...emptyTelemetry, state: "failed", error: reason })
        this.reconnectLoop.delete(id)
        this.state.error = reason
        this.emit()
      }
      throw error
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
        if (this.dev.active) this.dev.stop("connectionLost")
        else void this.automatic?.stop("connectionLost")
      }
      this.emit()
      if (!wasPoweredOn && event.bluetoothState === "poweredOn") void this.resume().catch(() => {})
    } else if (event.type === "scanError") {
      this.state.error = nativeErrorCode(event.code)
      this.emit()
    } else if (event.type === "discovery") {
      const found = modelsForDiscovery(event)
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
  private currentConnection(id: string, token: string) {
    return this.connections.get(id)?.token === token && this.device(id) != null
  }
  private connectionLost(id: string, token: string) {
    if (!this.currentConnection(id, token)) return
    // Register owns handshake retries and their final error until its token is cleared.
    if (this.handshakeTokens.get(id) === token) return
    this.stopAutomaticOnLinkLoss(id)
    this.persistDisplayCache()
    this.clearLegacyTimer(id)
    this.scaleTimerEdges.delete(id)
    if (this.device(id)?.operation && this.device(id)?.operation !== "idle")
      this.rememberOperation(id, "checkDevice")
    this.patch(id, { ...emptyTelemetry, state: "disconnected" })
    if (!this.backgroundReads.has(id)) this.scheduleReconnect(id)
  }
  private createTransport(
    id: string,
    token: string,
    category: DeviceRecord["category"],
    model: DeviceModel,
  ) {
    return new NativeTransport(
      this.native,
      id,
      token,
      category === "scale" && scaleRequiresBond(model),
      gattForDevice(category, model),
      category === "machine" ? MACHINE_LINK : SCALE_LINK,
    )
  }
  private bindMachineEvents(
    id: string,
    model: (typeof MACHINE_MODELS)[number],
    expectedModel: DeviceModel | undefined,
    token: string,
    verification: { verified: boolean },
  ) {
    const transport = this.createTransport(id, token, "machine", model)
    const machine = new HappyGoDriver(transport, model, {
      queryAttempts: 3,
      queryTimeoutMs: 1500,
      ...(this.options.clock ? { clock: this.options.clock } : {}),
      ...this.options.driverOptions,
    })
    const unsubscribe = machine.onEvent((event) => {
      if (!this.currentConnection(id, token)) return
      if (event.type === "connection" && !event.connected) this.connectionLost(id, token)
      if (event.type === "response" && event.response.kind === "deviceInfo") {
        verification.verified =
          !!event.response.model && (!expectedModel || event.response.model === expectedModel)
        this.patch(id, {
          ...(verification.verified ? { model: event.response.model } : {}),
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
        const activeMode = modeForStateCode(status.stateCode)
        if (activeMode) this.rememberOperation(id, "running", activeMode)
        else if (isStoppedState(status.stateCode)) this.rememberOperation(id, "idle")
        else this.rememberOperation(id, "checkDevice")
        this.machineCommands.onStatus(id, status.stateCode)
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
    return { driver: machine, unsubscribe }
  }
  private bindScaleEvents(
    id: string,
    model: (typeof SCALE_MODELS)[number],
    expectedModel: DeviceModel | undefined,
    record: DeviceRecord,
    token: string,
    verification: { verified: boolean },
  ): { driver: ScaleDriver; unsubscribe: () => void } {
    if (isBookooModel(model)) return this.bindBookooEvents(id, model, token)
    if (isFelicitaModel(model)) return this.bindFelicitaEvents(id, model, token)
    if (!isBlackMirrorScaleModel(model)) throw new SessionFailure("unsupportedModel")
    return this.bindBlackMirrorEvents(id, model, expectedModel, record, token, verification)
  }
  private driverOptions() {
    return {
      ...(this.options.clock ? { clock: this.options.clock } : {}),
      ...this.options.driverOptions,
    }
  }
  private bindBlackMirrorEvents(
    id: string,
    model: BlackMirrorScaleModelId,
    expectedModel: DeviceModel | undefined,
    record: DeviceRecord,
    token: string,
    verification: { verified: boolean },
  ) {
    const transport = this.createTransport(id, token, "scale", model)
    const scale = new BlackMirrorDriver(transport, model, {
      legacySensor: record.sensor,
      ...this.driverOptions(),
    })
    const unsubscribe = scale.onEvent((event) => {
      if (!this.currentConnection(id, token)) return
      if (event.type === "connection" && !event.connected) this.connectionLost(id, token)
      if (event.type === "ready" && event.ready && model === "OLD_DOUBLE")
        verification.verified = true
      if (event.type === "response" && event.response.kind === "model") {
        verification.verified =
          !!event.response.model && (!expectedModel || event.response.model === expectedModel)
        if (verification.verified) this.patch(id, { model: event.response.model })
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
    return { driver: scale, unsubscribe }
  }
  private bindBookooEvents(id: string, model: BookooModelId, token: string) {
    const transport = this.createTransport(id, token, "scale", model)
    const scale = new BookooDriver(transport, model, this.driverOptions())
    const unsubscribe = scale.onEvent((event) => {
      if (!this.currentConnection(id, token)) return
      if (event.type === "connection" && !event.connected) this.connectionLost(id, token)
      if (event.type === "measurement") {
        const sample = event.sample
        this.patch(id, {
          weightGrams: sample.weightGrams,
          flowGramsPerSecond: sample.flowGramsPerSecond,
          timerSeconds: sample.measurement.timerSeconds,
          timerSource: "device",
          unit: sample.measurement.unit ?? "g",
          battery: sample.measurement.batteryPercent,
          batteryCheckedAtMs: sample.receivedAtMonotonicMs,
          overloadRaw: null,
          receivedAtMs: sample.receivedAtMonotonicMs,
        })
        this.autoStartScaleTimer(id, sample.weightGrams)
      }
    })
    return { driver: scale, unsubscribe }
  }
  private bindFelicitaEvents(id: string, model: FelicitaModelId, token: string) {
    const transport = this.createTransport(id, token, "scale", model)
    const scale = new FelicitaDriver(transport, model, this.driverOptions())
    const unsubscribe = scale.onEvent((event) => {
      if (!this.currentConnection(id, token)) return
      if (event.type === "connection" && !event.connected) this.connectionLost(id, token)
      if (event.type === "measurement") {
        const sample = event.sample
        this.patch(id, {
          weightGrams: sample.weightGrams,
          flowGramsPerSecond: null,
          unit: sample.measurement.unit,
          battery: sample.measurement.batteryPercent,
          batteryCheckedAtMs: sample.receivedAtMonotonicMs,
          overloadRaw: null,
          receivedAtMs: sample.receivedAtMonotonicMs,
        })
        this.autoStartScaleTimer(id, sample.weightGrams)
      }
    })
    return { driver: scale, unsubscribe }
  }
  private persistIdentifiedDevice(id: string, category: DeviceRecord["category"]) {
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
    this.reconnectLoop.delete(id)
    const reconnectTimer = this.reconnectTimers.get(id)
    if (reconnectTimer) this.clock.clearTimeout(reconnectTimer)
    this.reconnectTimers.delete(id)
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
    if (!model || !models.includes(model)) throw new SessionFailure("unsupportedModel")
    const category = MACHINE_MODELS.includes(model as (typeof MACHINE_MODELS)[number])
      ? "machine"
      : "scale"
    if (this.categoryHasCommand(category)) throw new SessionFailure("categoryBusy")
    const retryingSame =
      this.reconnecting.has(id) ||
      (this.connections.has(id) &&
        ["connecting", "pairing", "verifying"].includes(this.device(id)?.state ?? ""))
    if (
      this.state.devices.some(
        (device) =>
          device.category === category &&
          !["failed", "disconnected"].includes(device.state) &&
          !(retryingSame && device.id === id),
      )
    )
      throw new SessionFailure("categoryBusy")
    if (!candidate && !existing?.registered) throw new SessionFailure("deviceUnavailable")
    if (existing?.registered && existing.model !== model) throw new SessionFailure("modelMismatch")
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
    if (!this.reconnecting.has(id)) {
      this.state.devices = [...this.state.devices.filter((device) => device.id !== id), record]
      this.emit()
    }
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
      this.patch(id, { state: "failed", error: "connectionFailed" })
      throw new SessionFailure("connectionFailed")
    }
    const token = `${id}:${++sequence}`
    const verification = { verified: false }
    const { driver, unsubscribe } =
      category === "machine"
        ? this.bindMachineEvents(
            id,
            model as (typeof MACHINE_MODELS)[number],
            expectedModel,
            token,
            verification,
          )
        : this.bindScaleEvents(
            id,
            model as (typeof SCALE_MODELS)[number],
            expectedModel,
            record,
            token,
            verification,
          )
    const current = () => this.currentConnection(id, token)
    this.handshakeTokens.set(id, token)
    this.connections.set(id, { token, driver, unsubscribe })
    if (!this.reconnecting.has(id)) this.emit()
    let identified = false
    const onIdentified = () => {
      if (!current()) throw new SessionFailure("deviceUnavailable")
      if (
        (driver instanceof BlackMirrorDriver && model === "OLD_DOUBLE") ||
        driver instanceof BookooDriver ||
        driver instanceof FelicitaDriver
      )
        verification.verified = true
      if (!verification.verified) throw new SessionFailure("modelMismatch")
      this.persistIdentifiedDevice(id, category)
      identified = true
    }
    const connect = async () => {
      await driver.connect()
      if (!current()) return
      if (!this.reconnecting.has(id)) this.patch(id, { state: "verifying" })
      const loading =
        driver instanceof HappyGoDriver
          ? driver.initialize({ detectModel: !expectedModel, syncClock: true, onIdentified })
          : driver instanceof BlackMirrorDriver
            ? driver.initialize({ detectModel: !expectedModel, onIdentified })
            : driver.initialize({ onIdentified })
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
          if (scheduled) this.clock.clearTimeout(scheduled)
          this.reconnectTimers.delete(id)
          this.reconnectAttempts.delete(id)
          if (!current()) return
          this.patch(id, { ...emptyTelemetry, state: "connecting", error: undefined })
          await this.clock.sleep(2000)
          if (!current()) return
          await connect()
        }
        if (!verification.verified) throw new SessionFailure("modelMismatch")
      } catch (error) {
        const reason = sessionErrorCode(error)
        const reconnecting = this.reconnecting.has(id)
        const attempts = this.reconnectAttempts.get(id) ?? 0
        unsubscribe()
        await driver.disconnect().catch(() => {})
        if (!current()) return
        if (reconnecting) {
          if (!identified && attempts < 3) {
            // Auto-reconnect attempts leave the visible UI and message unchanged.
          } else {
            this.patch(id, {
              ...emptyTelemetry,
              state: identified ? "disconnected" : "failed",
              error: reason,
            })
            this.persistDisplayCache()
            if (!identified) this.reconnectLoop.delete(id)
          }
          throw error instanceof SessionFailure ? error : new SessionFailure(reason)
        }
        if (
          !identified &&
          !this.disposed &&
          RETRYABLE_CONNECT.has(reason) &&
          this.autoReconnectTarget(id)
        ) {
          // Initial retry is exhausted; hand off to the separate bounded auto-reconnect
          // loop without changing the visible state or surfacing the error yet.
          const scheduled = this.reconnectTimers.get(id)
          if (scheduled) this.clock.clearTimeout(scheduled)
          this.reconnectTimers.delete(id)
          this.reconnectAttempts.delete(id)
          this.state.error = undefined
          this.reconnectLoop.add(id)
          this.scheduleReconnect(id)
          return
        }
        const scheduled = this.reconnectTimers.get(id)
        if (scheduled) this.clock.clearTimeout(scheduled)
        this.reconnectTimers.delete(id)
        this.reconnectAttempts.delete(id)
        this.reconnectLoop.delete(id)
        this.patch(id, {
          ...emptyTelemetry,
          state: identified ? "disconnected" : "failed",
          error: reason,
        })
        this.persistDisplayCache()
        throw error instanceof SessionFailure ? error : new SessionFailure(reason)
      }
    } finally {
      if (this.handshakeTokens.get(id) === token) this.handshakeTokens.delete(id)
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
  syncClock(id: string, date = new Date()) {
    return this.machineCommands.syncClock(id, date)
  }
  setAppointment(id: string, appointment: Appointment) {
    return this.machineCommands.setAppointment(id, appointment)
  }
  refreshSettings(id: string) {
    return this.machineCommands.refreshSettings(id)
  }
  setWorkParameters(id: string, parameters: WorkParameters) {
    return this.machineCommands.setWorkParameters(id, parameters)
  }
  async refreshMachine(id: string) {
    this.machine(id)
    await this.refreshBattery(id)
  }
  async refreshBattery(id: string) {
    await this.readTelemetry(id)
  }
  private streamFreshnessMs() {
    return this.options.driverOptions?.timeoutMs ?? STREAM_FRESHNESS_MS
  }
  private async probeTelemetry(id: string, connection: Connection, model: DeviceModel) {
    const driver = connection.driver
    if (driver instanceof HappyGoDriver) {
      await driver.getDeviceState()
      return
    }
    if (driver instanceof BlackMirrorDriver) {
      if (model === "OLD_DOUBLE") await driver.getDeviceInfo()
      else await driver.getBattery()
      return
    }
    // BOOKOO and Felicita stream battery and weight without a query command. Treat a
    // silent notification stream like an unanswered periodic query.
    const receivedAt = this.device(id)?.receivedAtMs
    if (
      receivedAt == null ||
      !Number.isFinite(receivedAt) ||
      performance.now() - receivedAt > this.streamFreshnessMs()
    )
      throw new SessionFailure("timeout")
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
      await this.probeTelemetry(id, connection, record.model)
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
          if (timer) this.clock.clearTimeout(timer)
          this.reconnectTimers.delete(id)
          this.reconnectLoop.delete(id)
          this.clearLegacyTimer(id)
          this.scaleTimerEdges.delete(id)
          const current = this.device(id)
          if (current?.operation && current.operation !== "idle")
            this.rememberOperation(id, "checkDevice")
          this.patch(id, { ...emptyTelemetry, state: "disconnected", error: undefined })
          // The dropped connection was already removed above, so connectionLost
          // never runs for this failure; schedule the reconnect explicitly or
          // the device stays disconnected until a manual reconnect.
          this.scheduleReconnect(id)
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
  startOperation(id: string, mode: PcmMode) {
    return this.machineCommands.startOperation(id, mode)
  }
  async stopOperation(id: string) {
    if (this.automatic?.active && this.state.automaticExtraction?.machineId === id) {
      if (this.dev.active) {
        this.dev.stop("manual")
        return
      }
      return this.automatic.stop("manual")
    }
    await this.machineCommands.stopOperation(id)
  }
  private machine(id: string) {
    const driver = this.connections.get(id)?.driver
    if (!(driver instanceof HappyGoDriver) || this.device(id)?.state !== "ready")
      throw new SessionFailure("deviceUnavailable")
    return driver
  }
  private saved({
    id,
    name,
    model,
    category,
    presets,
    temperatureUnit,
    preheatTemperature,
    preheatExtraction,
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
      preheatExtraction,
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
  setTemperature(id: string, value: number, unit: TemperatureUnit) {
    return this.machineCommands.setTemperature(id, value, unit)
  }
  startPreheat(id: string, value: number, unit: TemperatureUnit, includeExtraction: boolean) {
    return this.machineCommands.startPreheat(id, value, unit, includeExtraction)
  }
  async setTemperatureUnit(id: string, unit: TemperatureUnit) {
    this.machineCommands.setTemperatureUnit(id, unit)
  }
  async savePreset(id: string, name: string, value: number, unit: TemperatureUnit) {
    this.machineCommands.savePreset(id, name, value, unit)
  }
  applyPreset(id: string, presetId: string) {
    return this.machineCommands.applyPreset(id, presetId)
  }
  async removePreset(id: string, presetId: string) {
    this.machineCommands.removePreset(id, presetId)
  }
  private async disconnect(id: string, selected = false) {
    this.stopAutomaticOnLinkLoss(id)
    this.persistDisplayCache()
    const connection = this.connections.get(id)
    connection?.unsubscribe()
    this.connections.delete(id)
    this.backgroundReads.delete(id)
    this.reconnectLoop.delete(id)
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
    if (timer) this.clock.clearTimeout(timer)
    this.reconnectTimers.delete(id)
    this.reconnectAttempts.delete(id)
    this.reconnectLoop.delete(id)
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
      this.machineCommands.clear(id)
      this.emit()
    } finally {
      this.changingCategories.delete(category)
    }
  }
  async selectSensor(id: string, sensor: LegacySensor) {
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
    const device = this.device(id)
    if (
      !device ||
      device.state !== "ready" ||
      (!(driver instanceof BlackMirrorDriver) &&
        !(driver instanceof BookooDriver) &&
        !(driver instanceof FelicitaDriver))
    )
      throw new SessionFailure("deviceUnavailable")
    if (action === "tare") await driver.tare()
    else if (action === "startTimer") await driver.startTimer()
    else if (action === "pauseTimer") await driver.pauseTimer()
    else await driver.resetTimer()
    if (action === "tare") {
      const edge = this.scaleTimerEdges.get(id)
      if (edge) edge.weight = 0
      return
    }
    if (appTimerModel(device.model)) {
      const timer = this.legacyTimers.get(id) ?? { elapsed: 0 }
      if (timer.started != null) timer.elapsed += (performance.now() - timer.started) / 1000
      if (timer.tick) this.clock.clearInterval(timer.tick)
      timer.started = undefined
      if (action === "resetTimer") timer.elapsed = 0
      if (action === "startTimer") {
        timer.started = performance.now()
        timer.tick = this.clock.setInterval(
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
    if (timer?.tick) this.clock.clearInterval(timer.tick)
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
  async dispose() {
    if (this.dev.active) this.dev.stop("background")
    else await this.automatic?.stop("background")
    this.persistDisplayCache()
    this.disposed = true
    for (const timer of this.reconnectTimers.values()) this.clock.clearTimeout(timer)
    this.reconnectTimers.clear()
    this.reconnectLoop.clear()
    this.handshakeTokens.clear()
    this.machineCommands.dispose()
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
