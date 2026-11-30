import { temperatureFromWire, temperatureRange } from "@espr/happygo-ble"

import type { DeviceRecord } from "@/services/devices/types"

import type { ExtractionProfile } from "../extraction/types"
import { SessionFailure } from "../SessionFailure"
import { profileFromCurrent, validatePresetParameters } from "./deviceProfile"

export interface AutomaticProfileHost {
  activeOperation(): boolean
  automaticActive(): boolean
  automaticRestoreActive(): boolean
  device(id: string): DeviceRecord | undefined
  saveProfile(id: string, profile: ExtractionProfile): void
}

/** Phone-side automatic-extraction recipe selection and validation. */
export class AutomaticProfileStore {
  constructor(private readonly host: AutomaticProfileHost) {}

  select(id: string, presetId: string) {
    this.requireIdle()
    const device = this.machine(id)
    const preset = device.presets?.find((item) => item.id === presetId)
    if (!preset) throw new SessionFailure("invalidSetting")
    this.host.saveProfile(id, {
      presetId: preset.id,
      name: preset.name,
      wire: preset.wire,
      unit: preset.unit,
      parameters: { ...preset.parameters },
    })
  }

  /**
   * Stores a manual automatic-extraction profile in the phone-side display cache.
   * It is applied only when a shot starts and never written to the machine here.
   */
  set(id: string, profile: ExtractionProfile) {
    this.requireIdle()
    const device = this.machine(id)
    const bounds = device.temperatureSettings
    const work = device.workParameters
    if (!bounds || !work) throw new SessionFailure("deviceUnavailable")
    const parameters = { ...profile.parameters }
    validatePresetParameters(device, parameters)
    if (!Number.isFinite(profile.wire)) throw new SessionFailure("invalidSetting")
    const value = temperatureFromWire(profile.wire, profile.unit)
    const range = temperatureRange(bounds.minWire, bounds.maxWire, profile.unit)
    if (value < range.min || value > range.max) throw new SessionFailure("invalidSetting")
    this.host.saveProfile(id, { wire: profile.wire, unit: profile.unit, parameters })
  }

  /** First automatic-extraction entry captures the machine's current settings. */
  ensure(id: string) {
    if (
      this.host.activeOperation() ||
      this.host.automaticActive() ||
      this.host.automaticRestoreActive()
    )
      return
    const device = this.host.device(id)
    if (
      !device ||
      device.category !== "machine" ||
      !device.registered ||
      device.state !== "ready" ||
      device.automaticExtractionProfile ||
      device.lastKnown?.automaticExtractionProfile
    )
      return
    this.host.saveProfile(id, profileFromCurrent(device))
  }

  private requireIdle() {
    if (
      this.host.activeOperation() ||
      this.host.automaticActive() ||
      this.host.automaticRestoreActive()
    )
      throw new SessionFailure("operationActive")
  }

  private machine(id: string) {
    const device = this.host.device(id)
    if (!device || device.category !== "machine" || !device.registered)
      throw new SessionFailure("deviceUnavailable")
    return device
  }
}
