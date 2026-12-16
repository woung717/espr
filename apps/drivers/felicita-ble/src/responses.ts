import type { WeightUnit } from './models';
import { ProtocolError } from './protocol';

const FRAME_LENGTH = 18;
const OUNCE_GRAMS = 28.349523125;
export const BATTERY_EMPTY_RAW = 129;
export const BATTERY_FULL_RAW = 158;
export interface Measurement {
  kind: 'measurement';
  /** Exact 18-byte notification frame snapshot. */
  frame: Uint8Array;
  sign: '+' | '-';
  /** Original sign byte, preserved for tolerated 0x20/0x00 positive signs. */
  signByte: number;
  /** Six ASCII digits exactly as received. */
  digits: string;
  /** Unsigned six-digit integer parsed from bytes 3..8. */
  rawValue: number;
  unit: WeightUnit;
  /**
   * Signed weight in the reported unit (g: /100). oz uses /1000, but the ounce
   * layout is unverified: community sources disagree between /1000 and /10000.
   */
  weight: number;
  /** Signed weight normalized to grams (oz uses 28.349523125 g/oz). */
  weightGrams: number;
  batteryRaw: number;
  batteryPercent: number;
  /** Bytes 11..14 are unverified/unknown; no timer is inferred from them. */
  unknownBytes: Uint8Array;
  /** Bytes 16..17 are preserved; the CR/LF sample tail is not required. */
  tailBytes: Uint8Array;
  /** No scale-reported timer is verified by available protocol evidence. */
  timerSeconds: null;
}
export type Response = Measurement;
/** Linear 129..158 raw range clamped before rounding so out-of-range bytes stay 0..100. */
export function batteryPercent(raw: number): number {
  if (!Number.isFinite(raw)) {
    throw new RangeError('Invalid battery raw value');
  }
  const clamped = Math.min(BATTERY_FULL_RAW, Math.max(BATTERY_EMPTY_RAW, raw));
  return Math.round(((clamped - BATTERY_EMPTY_RAW) / (BATTERY_FULL_RAW - BATTERY_EMPTY_RAW)) * 100);
}
export function decodeMeasurement(data: Uint8Array): Measurement {
  if (!(data instanceof Uint8Array)) {
    throw new TypeError('Frame must be a Uint8Array');
  }
  if (data.length !== FRAME_LENGTH) {
    throw new ProtocolError(
      `Invalid frame length: expected ${FRAME_LENGTH} bytes, received ${data.length}`,
      'invalidLength',
    );
  }
  if (data[0] !== 0x01 || data[1] !== 0x02) {
    throw new ProtocolError('Invalid frame header', 'invalidHeader');
  }
  const signByte = data[2];
  let sign: '+' | '-';
  if (signByte === 0x2b || signByte === 0x20 || signByte === 0x00) {
    sign = '+';
  } else if (signByte === 0x2d) {
    sign = '-';
  } else {
    throw new ProtocolError(
      `Invalid weight sign byte: 0x${signByte.toString(16).padStart(2, '0')}`,
      'invalidSign',
    );
  }
  let digits = '';
  for (let index = 3; index <= 8; index++) {
    const byte = data[index];
    if (byte < 0x30 || byte > 0x39) {
      throw new ProtocolError('Invalid weight digits', 'invalidDigits');
    }
    digits += String.fromCharCode(byte);
  }
  const rawValue = Number.parseInt(digits, 10);
  const unitText = String.fromCharCode(data[9], data[10]).trim().toLowerCase();
  let unit: WeightUnit;
  if (unitText === 'g') {
    unit = 'g';
  } else if (unitText === 'oz') {
    unit = 'oz';
  } else {
    throw new ProtocolError('Unknown weight unit', 'unknownUnit');
  }
  const magnitude = unit === 'g' ? rawValue / 100 : rawValue / 1000;
  const applySign = (value: number): number => (sign === '-' && value !== 0 ? -value : value);
  const weight = applySign(magnitude);
  const weightGrams = applySign(unit === 'g' ? magnitude : magnitude * OUNCE_GRAMS);
  const batteryRaw = data[15];
  return {
    kind: 'measurement',
    frame: data.slice(),
    sign,
    signByte,
    digits,
    rawValue,
    unit,
    weight,
    weightGrams,
    batteryRaw,
    batteryPercent: batteryPercent(batteryRaw),
    unknownBytes: data.slice(11, 15),
    tailBytes: data.slice(16, 18),
    timerSeconds: null,
  };
}
export function decodeFrame(data: Uint8Array): Measurement {
  return decodeMeasurement(data);
}
export function parseResponse(data: Uint8Array): Response {
  return decodeMeasurement(data);
}
export function cloneMeasurement(measurement: Measurement): Measurement {
  return {
    ...measurement,
    frame: measurement.frame.slice(),
    unknownBytes: measurement.unknownBytes.slice(),
    tailBytes: measurement.tailBytes.slice(),
  };
}
