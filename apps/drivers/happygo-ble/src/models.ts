export const MODEL_IDS = ['PCM03', 'PCM03S', 'PCM03SPRO', 'PCM03SMAX', 'PCM03SMAXP'] as const;
export type ModelId = (typeof MODEL_IDS)[number];
export type MachineModelId = ModelId;
export type Family = 'pcm';
export interface ModelProfile {
  readonly id: ModelId;
  readonly family: Family;
  readonly verification: 'static-analysis-only';
}
export const MODELS: Readonly<Record<ModelId, ModelProfile>> = Object.freeze(
  Object.fromEntries(
    MODEL_IDS.map((id) => [
      id,
      Object.freeze({
        id,
        family: 'pcm',
        verification: 'static-analysis-only',
      }),
    ]),
  ) as Record<ModelId, ModelProfile>,
);
export function profile(id: ModelId): ModelProfile {
  if (!Object.prototype.hasOwnProperty.call(MODELS, id)) {
    throw new Error(`Unknown model: ${id}`);
  }
  return MODELS[id];
}
export interface DiscoveryHint {
  family: Family | 'bootloader';
  model?: ModelId;
  needsModelConfirmation: boolean;
}
/** Hi-t-1 is the scan filter in this APK. Its suffix is not a product identity. */
export function identifyAdvertisement(name: string | null | undefined): DiscoveryHint | undefined {
  if (!name) {
    return undefined;
  }
  if (name.startsWith('BL_PCM03')) {
    return { family: 'bootloader', needsModelConfirmation: true };
  }
  if (name.startsWith('Hi-t-1')) {
    return { family: 'pcm', needsModelConfirmation: true };
  }
  return undefined;
}
/** Project number from device-info, never a guess based on an advertisement suffix. */
export function identifyProject(project: string): ModelId | undefined {
  const value = project.trim().toUpperCase();
  return MODEL_IDS.find((id) => id === value);
}

/** PCM machines expose one GATT service regardless of project number. */
export interface GattProfile {
  readonly service: string;
  readonly notify: string;
  readonly write: string;
}
export const GATT: GattProfile = Object.freeze({
  service: '0000fff0-0000-1000-8000-00805f9b34fb',
  notify: '0000fff1-0000-1000-8000-00805f9b34fb',
  write: '0000fff2-0000-1000-8000-00805f9b34fb',
});
