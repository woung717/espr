import { type Appointment, type PcmMode, pcmModeFromIndex } from './commands';
import type { Family, ModelId } from './models';
import { identifyProject } from './models';
import { type Message, ProtocolError } from './protocol';
export const PCM_STATES = [
  'standby',
  'hotExtractioning',
  'hotExtractionComplete',
  'coldExtractioning',
  'coldExtractionComplete',
  'hotWatering',
  'hotWaterComplete',
] as const;
/** Running PCM state index per extraction mode; other indices are stopped or transitional. */
export const PCM_MODE_STATES: Readonly<Record<PcmMode, number>> = Object.freeze({
  hotExtraction: 1,
  hotWater: 5,
  onlyExtraction: 3,
});
const PCM_STOPPED_STATES = new Set([0, 2, 4, 6]);
export function modeForStateCode(code: number | null | undefined): PcmMode | undefined {
  return (Object.keys(PCM_MODE_STATES) as PcmMode[]).find((mode) => PCM_MODE_STATES[mode] === code);
}
export function isStoppedState(code: number | null | undefined): boolean {
  return code != null && PCM_STOPPED_STATES.has(code);
}
export const PCM_ERRORS = [
  'normal',
  'dryBurning',
  'batteryOverheating',
  'heatingShortCircuit',
  'lowBatteryHot',
  'lowBattery',
] as const;
export interface Status {
  kind: 'status';
  family: Family;
  batteryValue: number;
  batteryPercent: number;
  batteryLevel: number;
  charging: boolean;
  full: boolean;
  temperature: { value: number; unit: 'celsius' | 'fahrenheit' };
  stateCode: number;
  state: string;
  errorCode: number;
  error: string;
  presetWire?: number;
  raw: Uint8Array;
}
export interface RangeValue {
  min: number;
  max: number;
  value: number;
}
export interface WorkParameterSettings {
  kind: 'workParameters';
  pressure: RangeValue;
  soaking: RangeValue;
  standstill: RangeValue;
  extraction?: RangeValue;
  extended: boolean;
  raw: Uint8Array;
}
export interface TemperatureSettings {
  kind: 'temperatureSettings';
  minWire: number;
  maxWire: number;
  presetWire: number;
  raw: Uint8Array;
}
export interface DeviceInformation {
  kind: 'deviceInfo';
  versionFields: readonly [string, string];
  hardwareVersion: string;
  firmwareVersion: string;
  project: string;
  model?: ModelId;
  productType?: number;
  reserved: number;
  raw: Uint8Array;
}
export interface History {
  kind: 'history';
  header: Uint8Array;
  days: readonly { daysAgo: number; cups: number }[];
  raw: Uint8Array;
}
export type Response =
  | Status
  | WorkParameterSettings
  | TemperatureSettings
  | DeviceInformation
  | History
  | { kind: 'appointment'; value: Appointment; raw: Uint8Array }
  | { kind: 'todayCups'; cups: number; raw: Uint8Array }
  | { kind: 'uninterpreted'; command: number; raw: Uint8Array };
function requireLength(data: Uint8Array, min: number): void {
  if (data.length < min) {
    throw new ProtocolError(`Truncated response: need ${min}, got ${data.length}`);
  }
}
function range(min: number, max: number, value: number): RangeValue {
  if (min > max) {
    throw new ProtocolError(`Invalid range: ${min}..${max}`);
  }
  return { min, max, value };
}
export function parseStatus(family: Family, data: Uint8Array): Status {
  requireLength(data, 6);
  const batteryValue = data[1] & 0x7f;
  let batteryLevel: number, charging: boolean, full: boolean;
  batteryLevel =
    batteryValue === 0
      ? 0
      : batteryValue < 25
        ? 1
        : batteryValue <= 50
          ? 2
          : batteryValue <= 75
            ? 3
            : 4;
  charging = !!(data[2] & 0x80);
  full = !!(data[2] & 0x40);
  if (data[2] & 0x20) {
    batteryLevel = 0;
  }
  if (full) {
    batteryLevel = 4;
  }
  const stateCode = data[4];
  const states = PCM_STATES;
  const errorCode = data[5];
  const errors = PCM_ERRORS;
  return {
    kind: 'status',
    family,
    batteryValue,
    batteryPercent: full ? 100 : Math.min(100, Math.max(0, batteryValue)),
    batteryLevel,
    charging: charging && !full,
    full,
    temperature: {
      value: data[3],
      unit: 'celsius',
    },
    stateCode,
    state: states[stateCode] ?? `unknown(${stateCode})`,
    errorCode,
    error: errors[errorCode] ?? `unknown(${errorCode})`,
    raw: data.slice(),
  };
}
export function parseWorkParameters(data: Uint8Array): WorkParameterSettings {
  requireLength(data, 7);
  const extended = data.length >= 10;
  // APK supports three-byte legacy writes; reads extraction in a guarded try block.
  let pressureMin = 0,
    pressureMax = 2;
  if (data.length > 11 && data[11] >= data[10]) {
    pressureMin = data[10];
    pressureMax = data[11];
  }
  return {
    kind: 'workParameters',
    pressure: range(pressureMin, pressureMax, data[0]),
    soaking: range(data[2], data[3], data[1]),
    standstill: range(data[5], data[6], data[4]),
    ...(extended ? { extraction: range(data[8], data[9], data[7]) } : {}),
    extended,
    raw: data.slice(),
  };
}
export function parseDeviceInformation(_family: Family, data: Uint8Array): DeviceInformation {
  requireLength(data, 2);
  let offset = 1;
  const readString = (): string => {
    requireLength(data, offset + 1);
    const size = data[offset++];
    requireLength(data, offset + size);
    const result = Array.from(data.slice(offset, offset + size), (x) =>
      String.fromCharCode(x),
    ).join('');
    offset += size;
    return result;
  };
  const first = readString(),
    second = readString(),
    project = readString();
  // Old PCM firmware uses project string length 0 or 1 as a legacy marker in this APK.
  const model =
    project.length <= 1 ? (project.length === 0 ? 'PCM03' : 'PCM03S') : identifyProject(project);
  return {
    kind: 'deviceInfo',
    reserved: data[0],
    versionFields: [first, second],
    hardwareVersion: first,
    firmwareVersion: second,
    project,
    model,
    ...(offset < data.length ? { productType: data[offset] } : {}),
    raw: data.slice(),
  };
}
export function parseResponse(family: Family, message: Message): Response {
  const data = message.payload;
  switch (message.command) {
    case 0x00:
      return parseStatus(family, data);
    case 0x08:
      return parseDeviceInformation(family, data);
    case 0x06:
      // Original handler completes even when saveCupData ignores a short reply.
      if (data.length < 2) {
        return { kind: 'uninterpreted', command: message.command, raw: data.slice() };
      }
      return {
        kind: 'history',
        header: data.slice(0, 2),
        days: Array.from(data.slice(2), (cups, daysAgo) => ({ cups, daysAgo })),
        raw: data.slice(),
      };
  }
  if (message.command === 0x24) {
    requireLength(data, 6);
    if (data[0] > 2 || data[1] > 23 || data[2] > 59 || data[3] > 1 || data[5] > 1) {
      throw new ProtocolError('Invalid appointment');
    }
    return {
      kind: 'appointment',
      value: {
        mode: pcmModeFromIndex(data[0]),
        hour: data[1],
        minute: data[2],
        tip: data[3] ? 'alarm' : 'silent',
        beepIndex: data[4],
        enabled: data[5] === 1,
      },
      raw: data.slice(),
    };
  }
  if (message.command === 0x19) {
    requireLength(data, 1);
    return { kind: 'todayCups', cups: data[0], raw: data.slice() };
  }
  if (family === 'pcm' && message.command === 0x15) {
    requireLength(data, 3);
    if (data[0] > data[1]) {
      throw new ProtocolError('Invalid temperature bounds');
    }
    return {
      kind: 'temperatureSettings',
      minWire: data[0],
      maxWire: data[1],
      presetWire: data[2],
      raw: data.slice(),
    };
  }
  if (family === 'pcm' && message.command === 0x17) {
    return parseWorkParameters(data);
  }
  return { kind: 'uninterpreted', command: message.command, raw: data.slice() };
}
