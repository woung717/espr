import { BlackMirrorDriver, identifyManufacturer, normalizeUuid } from "@espr/blackmirror-ble"
import { HappyGoDriver, identifyAdvertisement } from "@espr/happygo-ble"

import { NativeTransport } from "./NativeTransport"
import type { BleEvent, NativeBle } from "../../../modules/device-session/NativeBle"
import type {
  Candidate,
  DeviceModel,
  DeviceRecord,
  DeviceSession,
  SessionSnapshot,
} from "../../../modules/device-session/types"
import { MACHINE_MODELS, SCALE_MODELS } from "../../../modules/device-session/types"

export type SavedDevice = Pick<DeviceRecord, "id" | "name" | "model" | "category">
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
let sequence = 0

/** Public application session: registration completes only after native readiness, driver verification, and storage. */
export class EquipmentSession implements DeviceSession {
  private state: SessionSnapshot = {
    scanning: false,
    bluetoothState: "unknown",
    candidates: [],
    devices: [],
  }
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
        .map((record) => ({ ...record, registered: true, state: "disconnected" }))
    } catch {
      this.state.error = "storageFailed"
    }
    this.nativeSubscription = native.addListener("onEvent", (event) => this.onNative(event))
  }
  private snapshot(): SessionSnapshot {
    return JSON.parse(JSON.stringify(this.state))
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
      Object.assign(device, patch)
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
      this.state.scanning = event.scanning
      this.state.bluetoothState = event.bluetoothState
      this.emit()
    } else if (event.type === "scanError") {
      this.state.error = event.code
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
                  (uuid) => normalizeUuid(uuid) === "0000fff0-0000-1000-8000-00805f9b34fb",
                )
              ? [...MACHINE_MODELS, ...SCALE_MODELS]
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
  async register(id: string, model: DeviceModel) {
    this.state.error = undefined
    if (!models.includes(model)) {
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
    const existing = this.device(id)
    const candidate = this.state.candidates.find((item) => item.id === id)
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
      id,
      name: candidate?.name ?? existing?.name ?? model,
      model,
      category,
      registered: existing?.registered ?? false,
      state: "connecting",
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
    } catch {
      this.state.error = "connectionFailed"
      this.patch(id, { state: "failed", error: "connectionFailed" })
      return
    }
    const token = `${id}:${++sequence}`
    const transport = new NativeTransport(this.native, id, token, category === "scale")
    let driver: HappyGoDriver | BlackMirrorDriver
    let verified = false
    let unsubscribe: () => void
    const current = () => this.connections.get(id)?.token === token
    const disconnected = () => {
      if (!current()) return
      this.patch(id, {
        state: "disconnected",
        temperature: null,
        battery: null,
        weightGrams: null,
        flowGramsPerSecond: null,
        timerSeconds: null,
        receivedAtMs: null,
        machineState: null,
        machineError: null,
      })
    }
    if (category === "machine") {
      const machine = new HappyGoDriver(transport, model as (typeof MACHINE_MODELS)[number])
      driver = machine
      unsubscribe = machine.onEvent((event) => {
        if (!current()) return
        if (event.type === "connection" && !event.connected) disconnected()
        if (event.type === "response" && event.response.kind === "deviceInfo") {
          verified = event.response.model === model
          this.patch(id, {
            firmware: event.response.firmwareVersion,
            hardware: event.response.hardwareVersion,
          })
        }
        if (event.type === "response" && event.response.kind === "status") {
          const status = event.response
          this.patch(id, {
            temperature: status.temperature.value,
            battery: status.batteryValue,
            machineState: status.stateCode,
            machineError: status.errorCode,
            receivedAtMs: performance.now(),
          })
        }
      })
    } else {
      const scale = new BlackMirrorDriver(transport, model as (typeof SCALE_MODELS)[number])
      driver = scale
      unsubscribe = scale.onEvent((event) => {
        if (!current()) return
        if (event.type === "connection" && !event.connected) disconnected()
        if (event.type === "response" && event.response.kind === "model")
          verified = event.response.model === model
        if (event.type === "response" && event.response.kind === "battery")
          this.patch(id, { battery: event.response.percent })
        if (event.type === "response" && event.response.kind === "firmware")
          this.patch(id, { firmware: event.response.value })
        if (event.type === "measurement") {
          const sample = event.sample
          this.patch(id, {
            weightGrams: sample.weightGrams,
            flowGramsPerSecond: sample.flowGramsPerSecond,
            timerSeconds: sample.measurement.timerSeconds,
            overloadRaw: sample.measurement.overloadRaw,
            unit: sample.measurement.unit,
            receivedAtMs: sample.receivedAtMonotonicMs,
          })
        }
      })
    }
    this.connections.set(id, { token, driver, unsubscribe })
    this.emit()
    try {
      await driver.connect()
      if (!current()) return
      this.patch(id, { state: "verifying" })
      await driver.initialize()
      if (!verified) throw new Error("modelMismatch")
      if (driver instanceof HappyGoDriver && !driver.status) throw new Error("invalidData")
      const saved = this.state.devices
        .filter((device) => device.registered && device.id !== id)
        .map(({ id, name, model, category }) => ({ id, name, model, category }))
      try {
        this.store.save([...saved, { id, name: record.name, model, category }])
      } catch {
        throw new Error("storageFailed")
      }
      this.patch(id, { registered: true, state: "ready" })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      const code =
        typeof error === "object" && error && "code" in error ? String(error.code) : detail
      const reason = /Selected .*device reports|modelMismatch/.test(detail)
        ? "modelMismatch"
        : /unit/i.test(detail)
          ? "unknownUnit"
          : /timeout|timed out/i.test(detail)
            ? "timeout"
            : [
                  "storageFailed",
                  "pairingFailed",
                  "unauthorized",
                  "poweredOff",
                  "gattUnavailable",
                  "connectionFailed",
                  "deviceUnavailable",
                ].includes(code)
              ? code
              : "connectionFailed"
      unsubscribe()
      await driver.disconnect().catch(() => {})
      this.patch(id, {
        state: "failed",
        error: reason,
        temperature: null,
        weightGrams: null,
        flowGramsPerSecond: null,
        battery: null,
      })
      this.state.error = reason
      this.emit()
    }
  }
  async dispose() {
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
