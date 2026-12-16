export const MODEL_IDS = ['BOOKOO_THEMIS_ULTRA', 'BOOKOO_THEMIS_MINI'] as const;
export type ScaleModelId = (typeof MODEL_IDS)[number];
export type ModelId = ScaleModelId;
export const SCALE_MODEL_IDS = MODEL_IDS;
export type WeightUnit = 'g' | 'oz';
export type Family = 'bookoo-themis';

export interface ModelProfile {
  readonly id: ScaleModelId;
  readonly family: Family;
  readonly displayName: string;
  readonly requiresBond: boolean;
  readonly verification: 'documentation-only';
  /** Ultra has documented firmware query 0x0A / response 0x0C; Mini does not. */
  readonly supportsFirmwareQuery: boolean;
  /** Only Ultra documents automatic-mode event packets 0x0D. */
  readonly supportsAutoModeEvents: boolean;
  /** Only Ultra documents powder weight command 0x0D and report packet 0x0F. */
  readonly supportsPowderWeight: boolean;
  /** Inclusive valid range for command 0x02 (Mini 0..5, Ultra 0..3). */
  readonly beepLevelMax: number;
  readonly commandNotes: Readonly<Record<string, string>>;
}

const ultraCommandNotes = Object.freeze({
  tare: 'Mode/firmware dependent; unavailable during automatic running/done or charging.',
  beepLevel: 'Release 4.0.0+ valid range 00..03.',
  autoOff: '05..30 minutes.',
  startTimer: 'Effective in timing/ratio modes.',
  stopTimer: 'Stops the scale timer only; never stops a coffee machine.',
  resetTimer: 'Effective in timing/ratio modes.',
  tareAndStartTimer: 'Firmware-dependent automatic-mode behavior.',
  flowSmoothing: '00 off, 01 on.',
  firmwareQuery: '0x0A waits for 0x0C; protocol confirmation, release 3.0.4+.',
  powderWeight: '0x0D encodes grams * 10; beta 3.2.4+/release 4.0.0+.',
  shutdown: '0x15 release 4.0.0+; not valid while charging.',
  resetAutoOffCountdown: '0x25 release 4.0.1+; does not change configured duration.',
});

const miniCommandNotes = Object.freeze({
  tare: 'V1.0.2+ also effective in automatic ready; ignored during automatic running/done or calibration.',
  beepLevel: 'Valid range 00..05; device clamps values above 05, driver validates 0..5.',
  autoOff: '05..30 minutes.',
  startTimer:
    'Only effective in timing-mode when timer is reset; does not resume or start automatic extraction.',
  stopTimer: 'V1.0.0+ timing mode; V1.0.2+ ends automatic extraction from running.',
  resetTimer: 'Timing mode when stopped; ignored while running or in automatic mode.',
  tareAndStartTimer:
    'Weight-mode tares only; timing-mode tares/resets/starts; V1.4.2+ returns automatic done to ready.',
  flowSmoothing: '00 off, 01 on.',
  firmwareQuery: 'Not documented for Mini; 0x0A is Ultra-only.',
  powderWeight: 'Not documented for Mini; 0x0D/0x0F are Ultra-only.',
  shutdown:
    '0x15 public V1.4.3+; V1.4.2 used 0x11, older/beta unsupported; 0x11 is not auto-selected.',
  resetAutoOffCountdown:
    '0x25 public V1.4.3+; V1.4.2 used 0x12, older/beta unsupported; 0x12 is not auto-selected.',
});

export const MODELS: Readonly<Record<ScaleModelId, ModelProfile>> = Object.freeze({
  BOOKOO_THEMIS_ULTRA: Object.freeze({
    id: 'BOOKOO_THEMIS_ULTRA',
    family: 'bookoo-themis',
    displayName: 'BOOKOO Themis Ultra',
    requiresBond: false,
    verification: 'documentation-only',
    supportsFirmwareQuery: true,
    supportsAutoModeEvents: true,
    supportsPowderWeight: true,
    beepLevelMax: 3,
    commandNotes: ultraCommandNotes,
  }),
  BOOKOO_THEMIS_MINI: Object.freeze({
    id: 'BOOKOO_THEMIS_MINI',
    family: 'bookoo-themis',
    displayName: 'BOOKOO Themis Mini',
    requiresBond: false,
    verification: 'documentation-only',
    supportsFirmwareQuery: false,
    supportsAutoModeEvents: false,
    supportsPowderWeight: false,
    beepLevelMax: 5,
    commandNotes: miniCommandNotes,
  }),
});

export function profile(id: ScaleModelId): ModelProfile {
  if (!Object.prototype.hasOwnProperty.call(MODELS, id)) {
    throw new TypeError(`Unknown model: ${String(id)}`);
  }
  return MODELS[id];
}

export interface DiscoveryHint {
  readonly model: ScaleModelId;
  readonly source: 'name';
  readonly name: string;
  readonly suffix: string;
  readonly serviceAdvertised: boolean;
}

/**
 * Ultra: `BOOKOO_SC U <serial>` or `BOOKOO_SC_U_<serial>` (with the Ultra `U` marker).
 * Mini: `BOOKOO_SC <serial>` (no `U` marker; underscore delimiter is also tolerated).
 * Serial lengths vary in the field (for example four, three, or six characters), so the
 * patterns accept any non-empty alphanumeric/hyphen suffix rather than assuming four.
 * A reported missing-leading-B form is tolerated only when it still matches the
 * corresponding Ultra or Mini pattern. Service 0x0FFE alone never identifies a model.
 */
const ULTRA_NAME = /^(?:b?ookoo_sc)[ _]u[ _]([a-z0-9-]+)$/i;
const MINI_NAME = /^(?:b?ookoo_sc)[ _](?!u$)([a-z0-9-]+)$/i;

export function identifyAdvertisement(
  name: string | null | undefined,
  serviceUUIDs?: readonly string[] | null,
): DiscoveryHint | undefined {
  if (typeof name !== 'string') {
    return undefined;
  }
  const trimmed = name.trim();
  const ultra = ULTRA_NAME.exec(trimmed);
  const mini = ultra ? null : MINI_NAME.exec(trimmed);
  const match = ultra ?? mini;
  if (!match) {
    return undefined;
  }
  const serviceAdvertised =
    serviceUUIDs?.some(
      (uuid) => typeof uuid === 'string' && normalizeUuid(uuid) === GATT.service,
    ) ?? false;
  return {
    model: ultra ? 'BOOKOO_THEMIS_ULTRA' : 'BOOKOO_THEMIS_MINI',
    source: 'name',
    name: trimmed,
    suffix: match[1],
    serviceAdvertised,
  };
}

export interface GattProfile {
  readonly service: string;
  readonly notify: string;
  readonly write: string;
}

export const GATT: GattProfile = Object.freeze({
  service: '00000ffe-0000-1000-8000-00805f9b34fb',
  notify: '0000ff11-0000-1000-8000-00805f9b34fb',
  write: '0000ff12-0000-1000-8000-00805f9b34fb',
});

export function gattForModel(id: ScaleModelId): GattProfile {
  profile(id);
  return GATT;
}

export function normalizeUuid(uuid: string): string {
  const lower = uuid.toLowerCase();
  return /^[0-9a-f]{4}$/.test(lower) ? `0000${lower}-0000-1000-8000-00805f9b34fb` : lower;
}
