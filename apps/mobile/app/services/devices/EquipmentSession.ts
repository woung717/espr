import {
  BlackMirrorDriver,
  identifyManufacturer,
  normalizeUuid,
  gattForModel,
} from "@espr/blackmirror-ble"
import {
  HappyGoDriver,
  identifyAdvertisement,
  temperatureRange,
  temperatureToWire,
  type TemperatureUnit,
  type PcmMode,
  type WorkParameters,
  type Appointment,
  commands,
} from "@espr/happygo-ble"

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
  SessionSnapshot,
} from "../../../modules/device-session/types"
import { MACHINE_MODELS, SCALE_MODELS } from "../../../modules/device-session/types"

export type SavedDevice = Pick<
  DeviceRecord,
  | "id"
  | "name"
  | "model"
  | "category"
  | "presets"
  | "temperatureUnit"
  | "selected"
  | "sensor"
  | "operation"
  | "operationMode"
  | "timerMode"
>
export interface RegistrationStore {
  load(): SavedDevice[]
  save(devices: SavedDevice[]): void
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
let sequence = 0
const emptyTelemetry = Object.freeze({
  appointment: null,
  clockSyncedAt: null,
  workParameters: null,
  temperatureSettings: null,
  temperature: null,
  battery: null,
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

/** Public application session: registration completes only after native readiness, driver verification, and storage. */
export class EquipmentSession implements DeviceSession {
  private state: SessionSnapshot = {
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
  private changingEquipment = false
  private restoring?: Promise<void>
  private readonly reconnecting = new Set<string>()
  private readonly reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly reconnectAttempts = new Map<string, number>()
  private disposed = false
  private readonly listeners = new Set<(state: SessionSnapshot) => void>()
  private readonly connections = new Map<string, Connection>()
  private readonly nativeSubscription: { remove(): void }
  constructor(
    private readonly native: NativeBle,
    private readonly store: RegistrationStore,
  ) {
    try {
      this.state.devices = store
        .load()
        .filter(
          (record) =>
            models.includes(record.model) &&
            typeof record.id === "string" &&
            ["machine", "scale"].includes(record.category),
        )
        .map((record) => ({
          ...record,
          operation:
            record.operation && record.operation !== "idle"
              ? ("checkDevice" as const)
              : ("idle" as const),
          timerRunning: false,
          timerPaused: false,
          registered: true,
          state: "disconnected",
        }))
    } catch {
      this.state.error = "storageFailed"
    }
    this.nativeSubscription = native.addListener("onEvent", (event) => this.onNative(event))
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
      this.state.devices = this.state.devices.map((item) =>
        item === device ? { ...device, ...patch } : item,
      )
      this.emit()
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
    if (this.disposed) return Promise.resolve()
    this.restoring ??= this.restoreSaved().finally(() => {
      this.restoring = undefined
    })
    return this.restoring
  }
  private async restoreSaved() {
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
      if (!selected || !["failed", "disconnected"].includes(selected.state)) continue
      try {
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
    if (this.disposed || !this.reconnectable(id)) return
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
    if (event.type === "adapter") {
      const wasPoweredOn = this.state.bluetoothState === "poweredOn"
      this.state.scanning = event.scanning
      this.state.bluetoothState = event.bluetoothState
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
    const existing = this.device(id)
    const candidate = this.state.candidates.find((item) => item.id === id)
    const expectedModel = requestedModel ?? (existing?.registered ? existing.model : undefined)
    const model = expectedModel ?? candidate?.models[0]

    this.state.error = undefined
    if (this.pendingCommands.size) throw new SessionFailure("categoryBusy")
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
    const record: DeviceRecord = {
      ...existing,
      id,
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
      if (!current()) return
      this.clearLegacyTimer(id)
      this.scaleTimerEdges.delete(id)
      if (this.device(id)?.operation && this.device(id)?.operation !== "idle")
        this.rememberOperation(id, "checkDevice")
      this.patch(id, { ...emptyTelemetry, state: "disconnected" })
      this.scheduleReconnect(id)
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
          if (activeMode) this.rememberOperation(id, "running", activeMode)
          else if (stoppedStates.has(status.stateCode)) this.rememberOperation(id, "idle")
          else this.rememberOperation(id, "checkDevice")
          this.patch(id, {
            temperature: status.temperature.value,
            battery: status.batteryValue,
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
        if (event.type === "response" && event.response.kind === "battery")
          this.patch(id, { battery: event.response.percent })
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
    const connect = async () => {
      await driver.connect()
      if (!current()) return
      this.patch(id, { state: "verifying" })
      if (driver instanceof HappyGoDriver) {
        await driver.initialize({ detectModel: !expectedModel, syncClock: true })
        this.patch(id, { clockSyncedAt: new Date().toISOString() })
      } else await driver.initialize({ detectModel: !expectedModel })
      if (!current()) return
    }
    try {
      try {
        await connect()
      } catch (error) {
        const reason = sessionErrorCode(error)
        if (this.disposed || this.reconnecting.has(id) || !RETRYABLE_CONNECT.has(reason))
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
      if (driver instanceof HappyGoDriver && !driver.status) throw new SessionFailure("invalidData")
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
      this.patch(id, { registered: true, selected: true, state: "ready" })
      this.reconnectAttempts.delete(id)
      const reconnectTimer = this.reconnectTimers.get(id)
      if (reconnectTimer) clearTimeout(reconnectTimer)
      this.reconnectTimers.delete(id)
    } catch (error) {
      const reason = sessionErrorCode(error)
      unsubscribe()
      await driver.disconnect().catch(() => {})
      if (!current()) return
      this.patch(id, { ...emptyTelemetry, state: "failed", error: reason })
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
    if (this.pendingCommands.has(id) || this.changingEquipment)
      throw new SessionFailure("categoryBusy")
    const driver = this.machine(id)
    this.pendingCommands.add(id)
    this.patch(id, { commandPending: true })
    try {
      await action(driver)
    } finally {
      this.pendingCommands.delete(id)
      this.patch(id, { commandPending: false })
    }
  }
  async syncClock(id: string, date = new Date()) {
    const value = new Date(date.getTime())
    await this.machineCommand(id, async (driver) => {
      await driver.syncTime(value)
      this.patch(id, { clockSyncedAt: value.toISOString() })
    })
  }
  async setAppointment(id: string, appointment: Appointment) {
    const value = { ...appointment }
    commands.setAppointment("pcm", value)
    if (value.beepIndex > 3) throw new SessionFailure("invalidSetting")
    if (this.activeOperation()) throw new SessionFailure("operationActive")
    await this.machineCommand(id, async (driver) => {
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
    await this.machineCommand(id, async (driver) => {
      await driver.getTemperatureSettings()
      await driver.getWorkParameters()
    })
  }
  async setWorkParameters(id: string, parameters: WorkParameters) {
    if (this.activeOperation()) throw new SessionFailure("operationActive")
    const value = { ...parameters }
    await this.machineCommand(id, async (driver) => {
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
    await this.machineCommand(id, async (driver) => {
      await driver.getDeviceState()
    })
  }
  async startOperation(id: string, mode: PcmMode) {
    if (!["hotExtraction", "hotWater", "onlyExtraction"].includes(mode))
      throw new SessionFailure("invalidSetting")
    if (this.activeOperation()) throw new SessionFailure("operationActive")
    await this.machineCommand(id, async (driver) => {
      await driver.getDeviceState()
      if (this.activeOperation() || driver.status?.errorCode !== 0)
        throw new SessionFailure("operationActive")
      this.savePatch(id, { operation: "starting", operationMode: mode })
      try {
        await driver.setWork(true, mode)
        await driver.getDeviceState()
        const expected = runningStates[mode]
        if (driver.status?.stateCode !== expected) throw new SessionFailure("operationUnconfirmed")
      } catch (error) {
        this.rememberOperation(id, "checkDevice")
        throw error
      }
    })
  }
  async stopOperation(id: string) {
    await this.machineCommand(id, async (driver) => {
      const mode = this.device(id)?.operationMode ?? "hotExtraction"
      this.rememberOperation(id, "stopping")
      try {
        await driver.setWork(false, mode)
        await driver.getDeviceState()
        if (!driver.status || !stoppedStates.has(driver.status.stateCode))
          throw new SessionFailure("stopUnconfirmed")
      } catch {
        this.rememberOperation(id, "checkDevice")
        throw new SessionFailure("stopUnconfirmed")
      }
    })
  }
  private saved({
    id,
    name,
    model,
    category,
    presets,
    temperatureUnit,
    selected,
    sensor,
    operation,
    operationMode,
    timerMode,
  }: DeviceRecord): SavedDevice {
    return {
      id,
      name,
      model,
      category,
      presets,
      temperatureUnit,
      selected,
      sensor,
      operation,
      operationMode,
      timerMode,
    }
  }
  private savePatch(id: string, patch: Partial<DeviceRecord>) {
    const updated = this.state.devices.map((device) =>
      device.id === id ? { ...device, ...patch } : device,
    )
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
    if (this.activeOperation()) throw new SessionFailure("operationActive")
    await this.machineCommand(id, async (driver) => {
      await driver.setTemperature(value, unit)
      await driver.getTemperatureSettings()
      if (this.device(id)?.temperatureSettings?.presetWire !== temperatureToWire(value, unit))
        throw new SessionFailure("invalidData")
    })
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
    this.savePatch(id, {
      presets: [
        ...(device.presets ?? []).filter((preset) => preset.name !== name.trim()),
        { name: name.trim(), wire },
      ],
    })
  }
  async removePreset(id: string, name: string) {
    if (!this.device(id)?.registered) throw new SessionFailure("deviceUnavailable")
    this.savePatch(id, {
      presets: (this.device(id)?.presets ?? []).filter((preset) => preset.name !== name),
    })
  }
  private async disconnect(id: string) {
    const connection = this.connections.get(id)
    if (connection) {
      await connection.driver.disconnect()
      connection.unsubscribe()
      if (this.connections.get(id) === connection) this.connections.delete(id)
    }
    this.patch(id, { ...emptyTelemetry, selected: false, state: "disconnected" })
  }
  async selectDevice(id: string, model?: DeviceModel) {
    const locked = this.activeOperation()
    if (locked && locked.id !== id && !this.device(id)?.selected)
      throw new SessionFailure("operationActive")
    if (this.changingEquipment) throw new SessionFailure("categoryBusy")
    if (this.pendingCommands.size) throw new SessionFailure("categoryBusy")
    const selected =
      model ??
      this.device(id)?.model ??
      this.state.candidates.find((candidate) => candidate.id === id)?.models[0]
    if (!selected) throw new SessionFailure("deviceUnavailable")
    const category = MACHINE_MODELS.includes(selected as (typeof MACHINE_MODELS)[number])
      ? "machine"
      : "scale"
    this.changingEquipment = true
    try {
      for (const device of this.state.devices) {
        if (device.category === category && device.id !== id && this.connections.has(device.id))
          await this.disconnect(device.id)
      }
      if (this.device(id)?.state !== "ready") await this.register(id, model)
    } finally {
      this.changingEquipment = false
    }
  }
  async unregister(id: string) {
    if (this.activeOperation()) throw new SessionFailure("operationActive")
    if (this.pendingCommands.size) throw new SessionFailure("categoryBusy")
    if (this.changingEquipment) throw new SessionFailure("categoryBusy")
    this.changingEquipment = true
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
      this.state.devices = remaining
      this.emit()
    } finally {
      this.changingEquipment = false
    }
  }
  async selectSensor(id: string, sensor: "total" | "down" | "up") {
    const driver = this.connections.get(id)?.driver
    if (!(driver instanceof BlackMirrorDriver) || this.device(id)?.state !== "ready")
      throw new SessionFailure("deviceUnavailable")
    if (driver.model.id !== "OLD_DOUBLE" || !["total", "down", "up"].includes(sensor))
      throw new SessionFailure("invalidSetting")
    this.savePatch(id, { sensor, weightGrams: null })
    driver.selectLegacySensor(sensor)
  }
  async setScaleTimerMode(id: string, enabled: boolean) {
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
    this.disposed = true
    for (const timer of this.reconnectTimers.values()) clearTimeout(timer)
    this.reconnectTimers.clear()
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
