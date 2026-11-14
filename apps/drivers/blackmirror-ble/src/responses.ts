import { type ModelId, modelFromFirmware, type WeightUnit } from './models';
import { decodeText, type Frame, ProtocolError } from './protocol';
export interface Measurement {
  kind: 'measurement';
  weightRaw: number;
  flowRaw: number | null;
  /** Values remain null until unit 06 has been confirmed. */
  unit: WeightUnit | null;
  weight: number | null;
  flow: number | null;
  timerSeconds: number | null;
  overloadRaw: number | null;
  dual: boolean;
  downGrams: number | null;
  upGrams: number | null;
}
export type Response =
  | Measurement
  | { kind: 'ack'; code: number; accepted: boolean }
  | { kind: 'model'; name: string; model?: ModelId }
  | { kind: 'unit'; value: number; unit: WeightUnit | null }
  | { kind: 'timer'; status: number }
  | { kind: 'battery'; level: number; percent: number }
  | { kind: 'mode'; mode: number; stage: number; weightRaw?: number }
  | { kind: 'ratio'; raw: number }
  | { kind: 'powderControl'; status: number; weightRaw: number }
  | { kind: 'saturation'; status: number; seconds: number }
  | { kind: 'name' | 'firmware' | 'serial'; value: string }
  | { kind: 'sound' | 'precision' | 'brightness'; value: number }
  | { kind: 'standby'; timingRaw: number; normalRaw?: number }
  | { kind: 'sensitivity'; lockWeightRaw: number }
  | { kind: 'tare'; value: number }
  | { kind: 'unknown'; op: number; command: number; payload: Uint8Array };
function requireLength(payload: Uint8Array, min: number): DataView {
  if (payload.length < min) {
    throw new ProtocolError(`Payload requires at least ${min} bytes`);
  }
  return new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
}
export function parseResponse(frame: Frame, unit: WeightUnit | null): Response {
  const p = frame.payload;
  if (frame.op === 3) {
    requireLength(p, 1);
    return { kind: 'ack', code: p[0], accepted: p[0] === 1 };
  }
  // The APK parses all non-03 reports by command. Keep the report op in the frame;
  // only op 02 can satisfy a queued read, without assuming other op semantics.
  switch (frame.command) {
    case 1: {
      const view = requireLength(p, 8);
      const divisor = unit === 'oz' ? 100 : 10;
      const weightRaw = view.getInt32(0);
      const flowRaw = view.getInt16(4);
      return {
        kind: 'measurement',
        weightRaw,
        flowRaw,
        unit,
        weight: unit ? weightRaw / divisor : null,
        flow: unit ? flowRaw / divisor : null,
        timerSeconds: view.getUint16(6),
        overloadRaw: p[8] ?? null,
        dual: false,
        downGrams: null,
        upGrams: null,
      };
    }
    case 2:
      requireLength(p, 1);
      return { kind: 'timer', status: p[0] };
    case 3:
      return { kind: 'ratio', raw: requireLength(p, 2).getUint16(0) };
    case 4:
      return { kind: 'powderControl', status: p[0], weightRaw: requireLength(p, 5).getInt32(1) };
    case 5:
      requireLength(p, 2);
      return { kind: 'battery', level: p[0], percent: p[1] };
    case 6:
      requireLength(p, 1);
      return { kind: 'unit', value: p[0], unit: p[0] === 0 ? 'g' : p[0] === 1 ? 'oz' : null };
    case 7:
      requireLength(p, 1);
      return { kind: 'sound', value: p[0] };
    case 8: {
      const view = requireLength(p, 2);
      if (!((p[0] === 1 && p[1] === 0) || ((p[0] === 2 || p[0] === 3) && p[1] <= 5))) {
        throw new ProtocolError('Invalid mode/stage');
      }
      return {
        kind: 'mode',
        mode: p[0],
        stage: p[1],
        ...(p.length >= 6 ? { weightRaw: view.getInt32(2) } : {}),
      };
    }
    case 9: {
      const seconds = requireLength(p, 3).getUint16(1);
      if (p[0] < 1 || p[0] > 3 || seconds > 599) {
        throw new ProtocolError('Invalid saturation data');
      }
      return { kind: 'saturation', status: p[0], seconds };
    }
    case 0xc:
      return { kind: 'name', value: decodeText(p) };
    case 0xd:
      requireLength(p, 1);
      return { kind: 'tare', value: p[0] };
    case 0x10:
      return { kind: 'firmware', value: decodeText(p) };
    case 0x12:
      return { kind: 'serial', value: decodeText(p) };
    case 0x13: {
      const name = decodeText(p).trim();
      return { kind: 'model', name, model: modelFromFirmware(name) };
    }
    case 0x16: {
      const view = requireLength(p, 2);
      return {
        kind: 'standby',
        timingRaw: view.getUint16(0),
        ...(p.length >= 4 ? { normalRaw: view.getUint16(2) } : {}),
      };
    }
    case 0x17:
      requireLength(p, 1);
      return { kind: 'sensitivity', lockWeightRaw: p.length === 1 ? p[0] : p[1] };
    case 0x18:
      requireLength(p, 1);
      return { kind: 'precision', value: p[0] };
    case 0x25:
      requireLength(p, 1);
      if (p[0] > 100) {
        throw new ProtocolError('Invalid brightness');
      }
      return { kind: 'brightness', value: p[0] };
    default:
      return { kind: 'unknown', ...frame, payload: p.slice() };
  }
}
export function parseLegacyMeasurement(payload: Uint8Array): Measurement {
  const dual = payload[0] === 0x10;
  const view = requireLength(payload, dual ? 9 : 5);
  const weightRaw = view.getInt32(1, true);
  const downRaw = dual ? view.getInt32(5, true) : weightRaw;
  return {
    kind: 'measurement',
    weightRaw,
    flowRaw: null,
    unit: 'g',
    weight: weightRaw / 10,
    flow: null,
    timerSeconds: null,
    overloadRaw: null,
    dual,
    downGrams: downRaw / 10,
    upGrams: Math.max(0, weightRaw - downRaw) / 10,
  };
}
