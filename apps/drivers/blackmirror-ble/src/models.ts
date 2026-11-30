import type { CrcPolicy } from './protocol';

export const SCALE_MODEL_IDS = ['OLD_DOUBLE', 'DOT', 'BASIC3', 'ESPRO'] as const;
export type ScaleModelId = (typeof SCALE_MODEL_IDS)[number];
export type ModelId = ScaleModelId;
export type WeightUnit = 'g' | 'oz';
export interface ModelProfile {
  readonly id: ModelId;
  readonly family: 'legacy' | '2025';
  readonly firmwareName: string;
  readonly advertisementCode?: number;
  readonly requiresBond: boolean;
  readonly hasScreen: boolean;
  readonly panelHandBrew: boolean;
  readonly panelRatio: boolean;
  readonly saturation: boolean;
  readonly brightness: boolean;
  readonly restoreSourceMode: boolean;
  /** Receive CRC policy from the original app: DOT skips the check, BASIC3/ESPRO report and continue. */
  readonly rxCrc: CrcPolicy;
}
const profiles: Record<ModelId, ModelProfile> = {
  OLD_DOUBLE: {
    id: 'OLD_DOUBLE',
    family: 'legacy',
    firmwareName: 'TES08',
    requiresBond: false,
    hasScreen: true,
    panelHandBrew: true,
    panelRatio: true,
    saturation: false,
    brightness: false,
    restoreSourceMode: false,
    rxCrc: 'strict',
  },
  DOT: {
    id: 'DOT',
    family: '2025',
    firmwareName: 'TES017',
    advertisementCode: 1,
    requiresBond: true,
    hasScreen: false,
    panelHandBrew: false,
    panelRatio: false,
    saturation: false,
    brightness: false,
    restoreSourceMode: false,
    rxCrc: 'skip',
  },
  BASIC3: {
    id: 'BASIC3',
    family: '2025',
    firmwareName: 'TES016',
    advertisementCode: 2,
    requiresBond: true,
    hasScreen: true,
    panelHandBrew: true,
    panelRatio: true,
    saturation: false,
    brightness: false,
    restoreSourceMode: false,
    rxCrc: 'report',
  },
  ESPRO: {
    id: 'ESPRO',
    family: '2025',
    firmwareName: 'TES015',
    advertisementCode: 3,
    requiresBond: true,
    hasScreen: true,
    panelHandBrew: false,
    panelRatio: false,
    saturation: true,
    brightness: true,
    restoreSourceMode: true,
    rxCrc: 'report',
  },
};
for (const value of Object.values(profiles)) {
  Object.freeze(value);
}
export function profile(id: ModelId): ModelProfile {
  if (!Object.prototype.hasOwnProperty.call(profiles, id)) {
    throw new TypeError('Unknown model');
  }
  return profiles[id];
}
export function modelFromFirmware(value: string): ModelId | undefined {
  const name = value.replace(/\0/g, '').trim();
  return Object.values(profiles).find((p) => p.firmwareName === name)?.id;
}
export interface DiscoveryHint {
  model: ModelId;
  source: 'manufacturer' | 'legacy-service';
  protocolVersion?: number;
  broadcastType?: number;
  /** Legacy service detection is a candidate, confirmed using model information. */
  confirmed: boolean;
}
/** Company 0xffff VALUE only (company ID and advertising header already removed). */
export function identifyManufacturer(value: Uint8Array): DiscoveryHint | undefined {
  if (value.length < 2 || (value[0] !== 1 && value[0] !== 2)) {
    return undefined;
  }
  const model = Object.values(profiles).find((p) => p.advertisementCode === value[1]);
  return model
    ? {
        model: model.id,
        source: 'manufacturer',
        confirmed: true,
        broadcastType: value[0],
        protocolVersion: value[2],
      }
    : undefined;
}
export interface GattProfile {
  readonly service: string;
  readonly notify: string;
  readonly write: string;
}
export const GATT_2025: GattProfile = Object.freeze({
  service: '0000fff0-0000-1000-8000-00805f9b34fb',
  notify: '0000fff1-0000-1000-8000-00805f9b34fb',
  write: '0000fff2-0000-1000-8000-00805f9b34fb',
});
export const GATT_LEGACY: GattProfile = Object.freeze({
  service: '0000181d-0000-1000-8000-00805f9b34fb',
  notify: '00002a9d-0000-1000-8000-00805f9b34fb',
  write: '553f4e49-bf21-4468-9c6c-0e4fb5b17697',
});
export function gattForModel(id: ModelId): GattProfile {
  return profile(id).family === 'legacy' ? GATT_LEGACY : GATT_2025;
}
export function normalizeUuid(uuid: string): string {
  const lower = uuid.toLowerCase();
  return /^[0-9a-f]{4}$/.test(lower) ? `0000${lower}-0000-1000-8000-00805f9b34fb` : lower;
}
