import {
  CommandTimeoutError,
  HappyGoDriver,
  PCM_MODE_STATES,
  isStoppedState,
  modeForStateCode,
  temperatureMatchesWire,
  temperatureFromWire,
  temperatureRange,
  temperatureToWire,
  type Appointment,
  type PcmMode,
  type TemperatureUnit,
  type WorkParameters,
  commands,
} from "@espr/happygo-ble"

import type { DeviceRecord } from "@/services/devices/types"

import type { ExtractionProfile } from "../extraction/types"
import { SessionFailure, type SessionErrorCode } from "../SessionFailure"
import { validatePresetParameters, workParametersFrom } from "./deviceProfile"
import { isMachinePreset } from "./machinePresets"
import { TemporarySettingsRestore } from "./TemporarySettingsRestore"

/** Preheat runs a fixed extraction profile, then restores the machine's previous settings. */
const PREHEAT_PARAMETERS = {
  pressure: 8,
  soaking: 0,
  standstill: 0,
  extraction: 200,
} as const

export interface MachineCommandHost {
  device(id: string): DeviceRecord | undefined
  patch(id: string, patch: Partial<DeviceRecord>): void
  savePatch(id: string, patch: Partial<DeviceRecord>): void
  activeOperation(): DeviceRecord | undefined
  rememberOperation(id: string, operation: DeviceRecord["operation"], mode?: PcmMode): void
  machineCommand(id: string, action: (driver: HappyGoDriver) => Promise<void>): Promise<void>
  automaticActive(): boolean
  busy(id: string): boolean
  refreshState?(id: string): Promise<void>
  disposed(): boolean
  error(code: SessionErrorCode): void
}

/** Machine commands, presets and the preheat/automatic temporary-settings restore flow. */
export class MachineCommandRunner {
  private readonly restore: TemporarySettingsRestore
  private readonly preheatPhases = new Map<string, "starting" | "running">()
  private automaticMachineId?: string
  private automaticRestoreActive = false

  constructor(private readonly host: MachineCommandHost) {
    this.restore = new TemporarySettingsRestore({
      device: (id) => host.device(id),
      activeOperation: () => host.activeOperation(),
      automaticActive: () => host.automaticActive(),
      busy: (id) => host.busy(id),
      refreshState: (id) => host.refreshState?.(id) ?? Promise.resolve(),
      write: async (id, parameters, wire) => {
        await this.writeWorkParameters(id, parameters)
        await this.writeTemperature(id, wire, "fahrenheit")
      },
      error: (code) => host.error(code),
    })
  }

  get restoring() {
    return this.automaticRestoreActive
  }

  async syncClock(id: string, date = new Date()) {
    await this.host.machineCommand(id, async (driver) => {
      if (this.host.automaticActive()) throw new SessionFailure("operationActive")
      await driver.syncTime(date)
      this.host.patch(id, { clockSyncedAt: date.toISOString() })
    })
  }

  async setAppointment(id: string, value: Appointment) {
    // Validate before the clock write so a rejected appointment leaves no trace.
    commands.setAppointment(value)
    await this.host.machineCommand(id, async (driver) => {
      if (this.host.activeOperation() || this.host.automaticActive())
        throw new SessionFailure("operationActive")
      const date = new Date()
      await driver.syncTime(date)
      this.host.patch(id, { clockSyncedAt: date.toISOString() })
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
    if (this.host.automaticActive()) throw new SessionFailure("operationActive")
    await this.host.machineCommand(id, async (driver) => {
      await driver.getTemperatureSettings()
      await driver.getWorkParameters()
    })
  }

  async setWorkParameters(id: string, parameters: WorkParameters) {
    if (this.host.activeOperation() || this.host.automaticActive() || this.restoring)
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
    await this.host.machineCommand(id, async (driver) => {
      if (this.host.activeOperation() || (!allowAutomatic && this.host.automaticActive()))
        throw new SessionFailure("operationActive")
      const extraction = this.host.device(id)?.workParameters?.extraction
      if (
        extraction &&
        (value.extraction === undefined || (value.extraction - extraction.min) % 10 !== 0)
      )
        throw new SessionFailure("invalidSetting")
      await driver.setWorkParameters(value)
      const actual = this.host.device(id)?.workParameters
      if (
        !actual ||
        (Object.keys(value) as (keyof WorkParameters)[]).some(
          (key) => actual[key]?.value !== value[key],
        )
      )
        throw new SessionFailure("invalidData")
    })
  }

  async startOperation(id: string, mode: PcmMode) {
    if (this.host.automaticActive()) throw new SessionFailure("operationActive")
    if (!["hotExtraction", "hotWater", "onlyExtraction"].includes(mode))
      throw new SessionFailure("invalidSetting")
    if (this.host.activeOperation() || this.restoring) throw new SessionFailure("operationActive")
    await this.host.machineCommand(id, async (driver) => {
      await driver.getDeviceState()
      if (this.host.activeOperation() || driver.status?.errorCode !== 0)
        throw new SessionFailure("operationActive")
      this.host.savePatch(id, { operation: "starting", operationMode: mode })
      try {
        await driver.setWork(true, mode)
        await this.confirmOperation(driver, mode, true)
      } catch (error) {
        this.host.rememberOperation(id, "checkDevice")
        throw error
      }
    })
  }

  async stopOperation(id: string) {
    await this.host.machineCommand(id, async (driver) => {
      const mode = this.host.device(id)?.operationMode ?? "hotExtraction"
      this.host.rememberOperation(id, "stopping")
      try {
        await driver.setWork(false, mode)
      } catch (error) {
        // A missing stop receipt is not final: the firmware may publish the state late.
        // Keep the link and verify it read-only before reporting failure.
        if (!(error instanceof CommandTimeoutError)) {
          this.host.rememberOperation(id, "checkDevice")
          throw new SessionFailure("stopUnconfirmed")
        }
      }
      try {
        await this.confirmOperation(driver, mode, false)
      } catch {
        this.host.rememberOperation(id, "checkDevice")
        throw new SessionFailure("stopUnconfirmed")
      }
    })
  }

  private async confirmOperation(driver: HappyGoDriver, mode: PcmMode, enabled: boolean) {
    const expected = PCM_MODE_STATES[mode]
    const deadline = performance.now() + 3000
    do {
      if (this.host.disposed()) throw new SessionFailure("deviceUnavailable")
      await driver.getDeviceState()
      const status = driver.status
      if (status && status.errorCode === 0) {
        const confirmed = enabled
          ? status.stateCode === expected || status.stateCode === expected + 1
          : isStoppedState(status.stateCode)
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

  async setTemperature(id: string, value: number, unit: TemperatureUnit) {
    if (this.host.activeOperation() || this.host.automaticActive() || this.restoring)
      throw new SessionFailure("operationActive")
    await this.writeTemperature(id, value, unit)
  }

  private async writeTemperature(
    id: string,
    value: number,
    unit: TemperatureUnit,
    allowAutomatic = false,
  ) {
    await this.host.machineCommand(id, async (driver) => {
      if (this.host.activeOperation() || (!allowAutomatic && this.host.automaticActive()))
        throw new SessionFailure("operationActive")
      const receipt = await driver.setTemperature(value, unit)
      if (receipt.response.kind !== "temperatureSettings") await driver.getTemperatureSettings()
      const actual = this.host.device(id)?.temperatureSettings?.presetWire
      if (actual == null || !temperatureMatchesWire(actual, value, unit))
        throw new SessionFailure("invalidData")
    })
  }

  /**
   * Backs up the current target and extraction settings, runs one preheat cycle at
   * the chosen temperature, then restores both from the completion (or manual stop)
   * status. Extraction can be skipped to run the machine's heating-only mode.
   */
  async startPreheat(id: string, value: number, unit: TemperatureUnit, includeExtraction: boolean) {
    if (this.host.activeOperation() || this.host.automaticActive() || this.restoring)
      throw new SessionFailure("operationActive")
    const device = this.host.device(id)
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
    if (this.restore.has(id) || this.preheatPhases.has(id))
      throw new SessionFailure("operationActive")
    this.preheatPhases.set(id, "starting")
    this.restore.register({
      id,
      wire: bounds.presetWire,
      parameters: workParametersFrom(work),
      attempts: 0,
      kind: "preheat",
      onSuccess: () => {
        this.preheatPhases.delete(id)
        this.host.patch(id, { preheating: false, preheatFailed: false })
      },
      onFailure: () => {
        this.preheatPhases.delete(id)
        this.host.patch(id, { preheating: false, preheatFailed: true })
      },
    })
    try {
      await this.setWorkParameters(id, parameters)
      await this.setTemperature(id, value, unit)
      this.host.savePatch(id, {
        preheatFailed: false,
        preheatTemperature: { value, unit },
        preheatExtraction: includeExtraction,
        preheating: true,
      })
      // Work mode hotWater is the machine's heating-only mode; hotExtraction also brews.
      await this.startOperation(id, includeExtraction ? "hotExtraction" : "hotWater")
      this.preheatPhases.set(id, "running")
      const machineState = this.host.device(id)?.machineState
      if (isStoppedState(machineState)) this.queuePreheatRestore(id)
    } catch (error) {
      // A start may have reached the machine even when confirmation failed, so
      // only restore immediately when no operation is still in progress.
      if (this.host.activeOperation()) {
        this.preheatPhases.set(id, "running")
        this.queuePreheatRestore(id)
      } else await this.restore.run(id)
      throw error
    }
  }

  /** Called after a status event publishes the machine state. */
  onStatus(id: string, stateCode: number) {
    // Only preheat jobs own the preheat phase. Automatic restore jobs share the
    // restore registry and must not leave a stale preheat phase behind.
    if (!this.preheatPhases.has(id)) return
    if (modeForStateCode(stateCode)) this.preheatPhases.set(id, "running")
    else if (isStoppedState(stateCode)) this.queuePreheatRestore(id)
  }

  clear(id: string) {
    this.preheatPhases.delete(id)
    this.restore.cancel(id)
    if (this.automaticMachineId === id) {
      this.automaticRestoreActive = false
      this.automaticMachineId = undefined
    }
  }

  dispose() {
    this.preheatPhases.clear()
    this.automaticMachineId = undefined
    this.automaticRestoreActive = false
    this.restore.clear()
  }

  private queuePreheatRestore(id: string, delay = 250) {
    if (this.preheatPhases.get(id) !== "running") return
    this.restore.schedule(id, delay)
  }

  queueAutomaticRestore(delay = 250) {
    if (this.automaticMachineId) this.restore.schedule(this.automaticMachineId, delay)
  }

  restoreAutomaticSettings() {
    return this.restore.runAll()
  }

  /** Applies a preset only for the automatic shot; its caller restores it afterward. */
  async applyAutomaticRecipe(machine: DeviceRecord, preset: ExtractionProfile) {
    const bounds = machine.temperatureSettings
    const work = machine.workParameters
    if (!bounds || !work) throw new SessionFailure("deviceUnavailable")
    const parameters = { ...preset.parameters }
    validatePresetParameters(machine, parameters)
    if (!Number.isFinite(preset.wire)) throw new SessionFailure("invalidSetting")
    const value = temperatureFromWire(preset.wire, preset.unit)
    const range = temperatureRange(bounds.minWire, bounds.maxWire, preset.unit)
    if (value < range.min || value > range.max) throw new SessionFailure("invalidSetting")
    this.automaticMachineId = machine.id
    this.automaticRestoreActive = true
    const unit = machine.temperatureUnit ?? "celsius"
    this.restore.register({
      id: machine.id,
      wire: bounds.presetWire,
      parameters: workParametersFrom(work),
      attempts: 0,
      kind: "automatic",
      onSuccess: () => {
        this.automaticRestoreActive = false
        this.host.savePatch(machine.id, { temperatureUnit: unit })
      },
      onFailure: () => {
        this.automaticRestoreActive = false
      },
    })
    await this.writeWorkParameters(machine.id, parameters, true)
    await this.writeTemperature(machine.id, value, preset.unit, true)
    if (machine.temperatureUnit !== preset.unit)
      this.host.savePatch(machine.id, { temperatureUnit: preset.unit })
  }

  setTemperatureUnit(id: string, unit: TemperatureUnit) {
    if (!this.host.device(id)?.registered || !["celsius", "fahrenheit"].includes(unit))
      throw new SessionFailure("invalidData")
    this.host.savePatch(id, { temperatureUnit: unit })
  }

  savePreset(id: string, name: string, value: number, unit: TemperatureUnit) {
    const device = this.host.device(id)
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
    this.host.savePatch(id, {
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
    if (this.host.activeOperation() || this.host.automaticActive() || this.restoring)
      throw new SessionFailure("operationActive")
    const preset = this.host.device(id)?.presets?.find((item) => item.id === presetId)
    if (!isMachinePreset(preset)) throw new SessionFailure("invalidSetting")
    const snapshot = { ...preset, parameters: { ...preset.parameters } }
    await this.host.machineCommand(id, async (driver) => {
      if (this.host.activeOperation() || this.host.automaticActive())
        throw new SessionFailure("operationActive")
      const device = this.host.device(id)!
      const bounds = device.temperatureSettings
      if (!bounds || device.initializing) throw new SessionFailure("deviceUnavailable")
      const value = temperatureFromWire(snapshot.wire, snapshot.unit)
      const range = temperatureRange(bounds.minWire, bounds.maxWire, snapshot.unit)
      // Validate the complete snapshot before sending the first machine mutation.
      if (value < range.min || value > range.max) throw new SessionFailure("invalidSetting")
      validatePresetParameters(device, snapshot.parameters)
      const receipt = await driver.setTemperature(value, snapshot.unit)
      if (receipt.response.kind !== "temperatureSettings") await driver.getTemperatureSettings()
      const actualTemperature = this.host.device(id)?.temperatureSettings?.presetWire
      if (
        actualTemperature == null ||
        !temperatureMatchesWire(actualTemperature, value, snapshot.unit)
      )
        throw new SessionFailure("invalidData")
      if (this.host.activeOperation() || this.host.automaticActive())
        throw new SessionFailure("operationActive")
      validatePresetParameters(this.host.device(id)!, snapshot.parameters)
      await driver.setWorkParameters(snapshot.parameters)
      const actual = this.host.device(id)?.workParameters
      if (
        !actual ||
        (Object.keys(snapshot.parameters) as (keyof WorkParameters)[]).some(
          (key) => actual[key]?.value !== snapshot.parameters[key],
        )
      )
        throw new SessionFailure("invalidData")
      this.host.savePatch(id, { temperatureUnit: snapshot.unit })
    })
  }

  removePreset(id: string, presetId: string) {
    if (!this.host.device(id)?.registered) throw new SessionFailure("deviceUnavailable")
    this.host.savePatch(id, {
      presets: (this.host.device(id)?.presets ?? []).filter((preset) => preset.id !== presetId),
    })
  }
}
