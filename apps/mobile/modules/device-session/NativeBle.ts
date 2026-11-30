import { requireOptionalNativeModule, type NativeModule } from "expo"

export interface AdapterSnapshot {
  scanning: boolean
  bluetoothState: "poweredOn" | "poweredOff" | "unauthorized" | "unsupported" | "unknown"
}
export type BleEvent =
  | { type: "extraction"; snapshot: string }
  | ({ type: "adapter" } & AdapterSnapshot)
  | {
      type: "discovery"
      id: string
      name: string
      rssi: number
      services: string[]
      manufacturer?: number[] | null
    }
  | { type: "scanError"; code: string }
  | { type: "phase"; id: string; token: string; phase: "pairing" }
  | { type: "data"; id: string; token: string; bytes: number[] }
  | { type: "error"; id: string; token: string; code: string }
  | { type: "disconnected"; id: string; token: string }
export interface GattProfile {
  service: string
  notify: string
  write: string
}
export interface LinkOptions {
  /** ATT MTU to request on Android. iOS negotiates automatically and ignores this. */
  mtu: number
  /** Settle delay after MTU and CCCD complete before open resolves. */
  settleMs: number
}
/** Reasons the app may stop a native extraction; completion reasons come from Rust. */
export type NativeExtractionStopReason = "manual" | "background" | "connectionLost"
export interface NativeBle {
  setExtractionLearningInclusion?(id: string, included: boolean): Promise<string>
  saveFailedExtractionRecord?(id: string): Promise<void>
  deleteExtractionRecord?(id: string, legacyModels: string): Promise<void>
  retrainExtractionModels?(records: string): Promise<string>
  startExtraction?(config: string): Promise<void>
  stopExtraction?(reason: NativeExtractionStopReason): Promise<void>
  getExtractionSnapshot?(): Promise<string>
  getExtractionHistory?(): Promise<string>
  getExtractionRecord?(id: string): Promise<string | null>

  getState(): Promise<AdapterSnapshot>
  scan(): Promise<void>
  stopScan(): Promise<void>
  open(
    id: string,
    requiresBond: boolean,
    token: string,
    pairingProbe: number[],
    gatt: GattProfile,
    options: LinkOptions,
  ): Promise<void>
  read(id: string, token: string, service: string, characteristic: string): Promise<number[]>
  write(id: string, token: string, bytes: number[]): Promise<void>
  close(id: string, token: string): Promise<void>
  addListener(event: "onEvent", listener: (event: BleEvent) => void): { remove(): void }
}
export const nativeBle = requireOptionalNativeModule<
  NativeModule<{ onEvent: (event: BleEvent) => void }> & NativeBle
>("DeviceSession")
