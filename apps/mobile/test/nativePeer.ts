import { crc16 } from "@espr/blackmirror-ble"
import { encodeFrame } from "@espr/happygo-ble"

import type {
  BleEvent,
  GattProfile,
  LinkOptions,
  NativeBle,
} from "../modules/device-session/NativeBle"

export class NativePeer implements NativeBle {
  listeners = new Set<(event: BleEvent) => void>()
  links = new Map<string, string>()
  profiles: Array<{
    id: string
    requiresBond: boolean
    gatt: GattProfile
    options: LinkOptions
  }> = []
  written: number[][] = []
  pairingProbes: number[][] = []
  bondGate?: Promise<void>
  reportTareZero = false
  failBond = false
  wrongModel = false
  unit = 0
  appointment = [0, 8, 30, 0, 0, 1]
  requiresClock = false
  clockSynced = false
  machineState = 0
  machineBattery = 50
  machineChargeFlags = 0
  machineTemperature = 60
  scaleBattery = 90
  ignoreWork = false
  dropWorkReceipt = false
  workParameters = [1, 2, 0, 10, 3, 0, 10]
  target = 140
  temperatureMin = 100
  temperatureMax = 200
  reportedMachine = "PCM03SMAX"
  reportedScale = "TES016"
  emit(event: BleEvent) {
    for (const listener of this.listeners) listener(event)
  }
  addListener(_event: "onEvent", listener: (event: BleEvent) => void) {
    this.listeners.add(listener)
    return {
      remove: () => {
        this.listeners.delete(listener)
      },
    }
  }
  async getState(): ReturnType<NativeBle["getState"]> {
    return { scanning: false, bluetoothState: "poweredOn" as const }
  }
  async scan() {}
  async stopScan() {}
  async open(
    id: string,
    requiresBond: boolean,
    token: string,
    pairingProbe: number[],
    gatt: GattProfile,
    options: LinkOptions,
  ) {
    this.profiles.push({ id, requiresBond, gatt, options })
    this.links.set(id, token)
    if (requiresBond) {
      this.pairingProbes.push(pairingProbe)
      this.emit({ type: "phase", id, token, phase: "pairing" })
      if (this.failBond) throw Object.assign(new Error("pairingFailed"), { code: "pairingFailed" })
      await this.bondGate
    }
  }
  async read(
    _id: string,
    _token: string,
    _service: string,
    _characteristic: string,
  ): Promise<number[]> {
    return []
  }
  async close(id: string, token: string) {
    if (this.links.get(id) === token) this.links.delete(id)
  }
  data(id: string, bytes: number[]) {
    this.emit({ type: "data", id, token: this.links.get(id)!, bytes })
  }
  report(id: string, code: number, payload: number[]) {
    const data = [165, 90, 2, code, 0, payload.length, ...payload]
    const crc = crc16(Uint8Array.from(data))
    this.data(id, [...data, crc >> 8, crc & 255])
  }
  ack(id: string, code: number) {
    const data = [165, 90, 3, code, 0, 1, 1]
    const crc = crc16(Uint8Array.from(data))
    this.data(id, [...data, crc >> 8, crc & 255])
  }
  async write(id: string, _token: string, bytes: number[]) {
    this.written.push(bytes)
    if (bytes[0] === 127) {
      const code = bytes[4]
      if (code === 4) this.clockSynced = true
      if (code === 0 && this.requiresClock && !this.clockSynced) return
      if (code === 0x23) this.appointment = bytes.slice(5)
      if (code === 0x18) {
        this.workParameters[0] = bytes[5]
        this.workParameters[1] = bytes[6]
        this.workParameters[4] = bytes[7]
        if (bytes.length > 8) this.workParameters[7] = bytes[8]
      }
      if (code === 2 && !this.ignoreWork) {
        this.machineState = bytes[6] ? [5, 1, 3][bytes[5]] : 0
        if (this.dropWorkReceipt) return
      }
      if (code === 0x16) this.target = bytes[5]
      const project = this.wrongModel ? "unknown" : this.reportedMachine
      const payload =
        code === 8
          ? [0, 1, 65, 1, 66, project.length, ...Array.from(project, (c) => c.charCodeAt(0))]
          : code === 0
            ? [
                0,
                this.machineBattery,
                this.machineChargeFlags,
                this.machineTemperature,
                this.machineState,
                0,
              ]
            : code === 0x15
              ? [this.temperatureMin, this.temperatureMax, this.target]
              : code === 0x17
                ? this.workParameters
                : code === 0x24
                  ? this.appointment
                  : code === 0x16
                    ? [bytes[5]]
                    : [1]
      this.data(id, [...encodeFrame(code, payload, 126)])
    } else {
      const code = bytes[3]
      if (bytes[2] === 3) {
        this.ack(id, code)
        if (code === 0xd && this.reportTareZero) this.report(id, 1, [0, 0, 0, 0, 0, 0, 0, 0, 0])
        return
      }
      const payload =
        code === 19
          ? Array.from(this.wrongModel ? "TES017" : this.reportedScale, (c) => c.charCodeAt(0))
          : code === 6
            ? [this.unit]
            : code === 5
              ? [3, this.scaleBattery]
              : code === 8
                ? [1, 0]
                : code === 0x18
                  ? [10]
                  : [1]
      this.report(id, code, payload)
    }
  }
  discover(id: string, kind: "machine" | "scale") {
    this.emit({
      type: "discovery",
      id,
      name: kind === "machine" ? "Hi-t-1" : "Scale",
      rssi: -40,
      services: ["fff0"],
      manufacturer: kind === "scale" ? [1, 2] : undefined,
    })
  }
}
