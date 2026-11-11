import type { SessionErrorCode } from "../../app/services/devices/SessionFailure"

export const MACHINE_MODELS = ["PCM03", "PCM03S", "PCM03SPRO", "PCM03SMAX"] as const
export const SCALE_MODELS = ["DOT", "BASIC3", "ESPRO"] as const
export type DeviceModel = (typeof MACHINE_MODELS)[number] | (typeof SCALE_MODELS)[number]
export interface DeviceRecord {
  id: string
  name: string
  model: DeviceModel
  category: "machine" | "scale"
  registered: boolean
  state: "connecting" | "pairing" | "verifying" | "ready" | "disconnected" | "failed"
  error?: SessionErrorCode
  temperature?: number | null
  battery?: number | null
  charging?: boolean | null
  full?: boolean | null
  machineState?: number | null
  machineError?: number | null
  weightGrams?: number | null
  flowGramsPerSecond?: number | null
  timerSeconds?: number | null
  overloadRaw?: number | null
  unit?: "g" | "oz" | null
  firmware?: string | null
  hardware?: string | null
  receivedAtMs?: number | null
}
export interface Candidate {
  id: string
  name: string
  rssi: number
  models: DeviceModel[]
}
export interface SessionSnapshot {
  scanning: boolean
  bluetoothState: "poweredOn" | "poweredOff" | "unauthorized" | "unsupported" | "unknown"
  candidates: Candidate[]
  devices: DeviceRecord[]
  error?: SessionErrorCode | null
}
export interface DeviceSession {
  getState(): Promise<SessionSnapshot>
  scan(): Promise<void>
  stopScan(): Promise<void>
  register(id: string, model: DeviceModel): Promise<void>
  addListener(event: "onState", listener: (state: SessionSnapshot) => void): { remove(): void }
}
