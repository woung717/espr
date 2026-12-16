export const MODEL_IDS = ['FELICITA_ARC', 'FELICITA_PARALLEL', 'FELICITA_INCLINE'] as const;
export type ModelId = (typeof MODEL_IDS)[number];
export const SCALE_MODEL_IDS = MODEL_IDS;
export type ScaleModelId = ModelId;
export const DEFAULT_MODEL: ModelId = 'FELICITA_ARC';
export type WeightUnit = 'g' | 'oz';
export type ModelEvidence = 'primary-reverse-engineering' | 'community-protocol-compatible';
export interface ModelProfile {
  readonly id: ModelId;
  readonly displayName: string;
  readonly family: 'felicita';
  readonly advertisedName: string;
  readonly requiresBond: boolean;
  readonly verification: 'reverse-engineered';
  readonly evidence: ModelEvidence;
  readonly timerVerified: boolean;
  readonly flowVerified: boolean;
  readonly notes: string;
}
export const MODELS: Readonly<Record<ModelId, ModelProfile>> = Object.freeze({
  FELICITA_ARC: Object.freeze({
    id: 'FELICITA_ARC',
    displayName: 'Felicita Arc',
    family: 'felicita',
    advertisedName: 'FELICITA',
    requiresBond: false,
    verification: 'reverse-engineered',
    evidence: 'primary-reverse-engineering',
    timerVerified: false,
    flowVerified: false,
    notes: 'Primary reverse-engineering baseline for the shared FFE0/FFE1 18-byte frame protocol.',
  }),
  FELICITA_PARALLEL: Object.freeze({
    id: 'FELICITA_PARALLEL',
    displayName: 'Felicita Parallel',
    family: 'felicita',
    advertisedName: 'FELICITA',
    requiresBond: false,
    verification: 'reverse-engineered',
    evidence: 'community-protocol-compatible',
    timerVerified: false,
    flowVerified: false,
    notes:
      'Community-reported protocol-compatible variant; no verified model-specific differences and no physical hardware validation.',
  }),
  FELICITA_INCLINE: Object.freeze({
    id: 'FELICITA_INCLINE',
    displayName: 'Felicita Incline',
    family: 'felicita',
    advertisedName: 'FELICITA',
    requiresBond: false,
    verification: 'reverse-engineered',
    evidence: 'community-protocol-compatible',
    timerVerified: false,
    flowVerified: false,
    notes:
      'Community-reported protocol-compatible variant; no verified model-specific differences and no physical hardware validation.',
  }),
});
export function isModelId(value: unknown): value is ModelId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(MODELS, value);
}
export function profile(id: ModelId): ModelProfile {
  if (!isModelId(id)) {
    throw new Error(`Unknown model: ${id}`);
  }
  return MODELS[id];
}
export interface DiscoveryHint {
  /** All protocol-compatible candidates; the FELICITA name cannot distinguish models. */
  models: readonly ModelId[];
  source: 'name';
  confirmed: false;
}
/**
 * 0xFFE0 is a generic service also advertised by unrelated devices, so service
 * UUIDs never claim a scale. FELICITA in the name yields all compatible model candidates.
 */
export function identifyAdvertisement(
  name: string | null | undefined,
  serviceUUIDs?: readonly string[] | null,
): DiscoveryHint | undefined {
  void serviceUUIDs;
  if (typeof name !== 'string' || !name) {
    return undefined;
  }
  if (!name.trim().toLowerCase().includes('felicita')) {
    return undefined;
  }
  return { models: [...MODEL_IDS], source: 'name', confirmed: false };
}
/** 16-bit 0xFFE0/0xFFE1 expanded with the Bluetooth base UUID. */
export interface GattProfile {
  readonly service: string;
  readonly notify: string;
  readonly write: string;
}
export const GATT: GattProfile = Object.freeze({
  service: '0000ffe0-0000-1000-8000-00805f9b34fb',
  notify: '0000ffe1-0000-1000-8000-00805f9b34fb',
  write: '0000ffe1-0000-1000-8000-00805f9b34fb',
});
export const GATT_FELICITA: GattProfile = GATT;
export function gattForModel(id: ModelId): GattProfile {
  profile(id);
  return GATT;
}
export function normalizeUuid(uuid: string): string {
  const lower = uuid.toLowerCase();
  return /^[0-9a-f]{4}$/.test(lower) ? `0000${lower}-0000-1000-8000-00805f9b34fb` : lower;
}
