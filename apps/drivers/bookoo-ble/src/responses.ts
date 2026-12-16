import { type ModelId, profile, type WeightUnit } from './models';
import { FRAME_LENGTH, type Frame, ProtocolError } from './protocol';

export type Sign = '+' | '-';

export interface Measurement {
  kind: 'measurement';
  timerMilliseconds: number;
  timerSeconds: number;
  /** Raw weight-unit flag from byte 5 (0x01 g, 0x02 oz). Weight is always grams per docs. */
  unitRaw: number;
  unit: WeightUnit | null;
  weightSign: Sign;
  /** Signed weight in hundredths of a gram (the wire magnitude is weight * 100). */
  weightRaw: number;
  weightGrams: number;
  flowSign: Sign;
  /** Signed flow rate in hundredths of g/s. */
  flowRaw: number;
  flowGramsPerSecond: number;
  batteryPercent: number;
  /** Standby minutes * 10 from bytes 14..15 BE. */
  standbyRaw: number;
  standbyMinutes: number;
  /** Raw buzzer gear byte. */
  buzzer: number;
  smoothingRaw: number;
  smoothing: boolean;
}

export interface FirmwareVersionResponse {
  kind: 'firmwareVersion';
  /** Raw 16-bit application firmware value from bytes 2..3 BE. No version scheme is invented. */
  versionRaw: number;
  versionHigh: number;
  versionLow: number;
}

export const AUTO_MODE_STATES = ['stopped', 'started', 'ready', 'exitReady', 'exitDone'] as const;
export type AutoModeState = (typeof AUTO_MODE_STATES)[number];
export type AutoModeTimerAction = 'start' | 'stop';

export function autoModeTimerAction(state: AutoModeState): AutoModeTimerAction | undefined {
  if (state === 'started') {
    return 'start';
  }
  if (state === 'stopped') {
    return 'stop';
  }
  return undefined;
}

export interface AutoModeResponse {
  kind: 'autoMode';
  state: AutoModeState;
  stateCode: number;
  timerMilliseconds: number;
  timerSeconds: number;
  weightSign: Sign;
  weightRaw: number;
  weightGrams: number;
  resultSign: Sign;
  /** Signed average flow (g/s) or ratio result in hundredths, depending on scale mode. */
  resultRaw: number;
  result: number;
}

export interface PowderWeightResponse {
  kind: 'powderWeight';
  weightSign: Sign;
  /** Signed powder weight in hundredths of a gram (0x0F packet reports weight * 100). */
  weightRaw: number;
  weightGrams: number;
}

export interface UnknownResponse {
  kind: 'unknown';
  type: number;
  payload: Uint8Array;
  raw: Uint8Array;
}

export type Response =
  | Measurement
  | FirmwareVersionResponse
  | AutoModeResponse
  | PowderWeightResponse
  | UnknownResponse;

function ensurePayload(frame: Frame): Uint8Array {
  if (frame.payload.length !== FRAME_LENGTH - 3) {
    throw new ProtocolError('Invalid notification payload length', 'invalidLength');
  }
  return frame.payload;
}

function uint16(p: Uint8Array, offset: number): number {
  return (p[offset] << 8) | p[offset + 1];
}

function uint24(p: Uint8Array, offset: number): number {
  return (p[offset] << 16) | (p[offset + 1] << 8) | p[offset + 2];
}

function parseSign(value: number, name: string): Sign {
  if (value === 0x2b) {
    return '+';
  }
  if (value === 0x2d) {
    return '-';
  }
  throw new ProtocolError(`Invalid ${name}`, 'invalidSign');
}

function signed(magnitude: number, sign: Sign): number {
  if (magnitude === 0) {
    return 0;
  }
  return sign === '-' ? -magnitude : magnitude;
}

function parseMeasurement(p: Uint8Array): Measurement {
  const timerMilliseconds = uint24(p, 0);
  const unitRaw = p[3];
  const unit: WeightUnit | null = unitRaw === 1 ? 'g' : unitRaw === 2 ? 'oz' : null;
  const weightSign = parseSign(p[4], 'weight sign');
  const weightRaw = signed(uint24(p, 5), weightSign);
  const flowSign = parseSign(p[8], 'flow sign');
  const flowRaw = signed(uint16(p, 9), flowSign);
  const batteryPercent = p[11];
  if (batteryPercent > 100) {
    throw new ProtocolError(`Battery percentage out of range: ${batteryPercent}`, 'invalidBattery');
  }
  const standbyRaw = uint16(p, 12);
  const smoothingRaw = p[15];
  return {
    kind: 'measurement',
    timerMilliseconds,
    timerSeconds: timerMilliseconds / 1000,
    unitRaw,
    unit,
    weightSign,
    weightRaw,
    weightGrams: weightRaw / 100,
    flowSign,
    flowRaw,
    flowGramsPerSecond: flowRaw / 100,
    batteryPercent,
    standbyRaw,
    standbyMinutes: standbyRaw / 10,
    buzzer: p[14],
    smoothingRaw,
    smoothing: smoothingRaw !== 0,
  };
}

function parseFirmwareVersion(p: Uint8Array): FirmwareVersionResponse {
  const versionRaw = uint16(p, 0);
  return {
    kind: 'firmwareVersion',
    versionRaw,
    versionHigh: p[0],
    versionLow: p[1],
  };
}

function parseAutoMode(p: Uint8Array): AutoModeResponse {
  const stateCode = p[0];
  if (stateCode > 4) {
    throw new ProtocolError(`Invalid automatic-mode state: ${stateCode}`, 'invalidState');
  }
  const state = AUTO_MODE_STATES[stateCode];
  const timerMilliseconds = uint24(p, 1);
  const weightSign = parseSign(p[4], 'weight sign');
  const weightRaw = signed(uint24(p, 5), weightSign);
  const resultSign = parseSign(p[8], 'result sign');
  const resultRaw = signed(uint16(p, 9), resultSign);
  return {
    kind: 'autoMode',
    state,
    stateCode,
    timerMilliseconds,
    timerSeconds: timerMilliseconds / 1000,
    weightSign,
    weightRaw,
    weightGrams: weightRaw / 100,
    resultSign,
    resultRaw,
    result: resultRaw / 100,
  };
}

function parsePowderWeight(p: Uint8Array): PowderWeightResponse {
  const weightSign = parseSign(p[0], 'weight sign');
  const weightRaw = signed(uint24(p, 1), weightSign);
  return {
    kind: 'powderWeight',
    weightSign,
    weightRaw,
    weightGrams: weightRaw / 100,
  };
}

function unknownResponse(frame: Frame, p: Uint8Array): UnknownResponse {
  return {
    kind: 'unknown',
    type: frame.type,
    payload: p.slice(),
    raw: frame.raw.slice(),
  };
}

export function parseResponse(frame: Frame, model: ModelId = 'BOOKOO_THEMIS_ULTRA'): Response {
  const p = ensurePayload(frame);
  const capabilities = profile(model);
  switch (frame.type) {
    case 0x0b:
      return parseMeasurement(p);
    case 0x0c:
      return capabilities.supportsFirmwareQuery
        ? parseFirmwareVersion(p)
        : unknownResponse(frame, p);
    case 0x0d:
      return capabilities.supportsAutoModeEvents ? parseAutoMode(p) : unknownResponse(frame, p);
    case 0x0f:
      return capabilities.supportsPowderWeight ? parsePowderWeight(p) : unknownResponse(frame, p);
    default:
      return unknownResponse(frame, p);
  }
}
