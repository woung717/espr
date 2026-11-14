import type { Family } from './models';
import { byte, integer } from './protocol';
export type TemperatureUnit = 'celsius' | 'fahrenheit';
export type PcmMode = 'hotExtraction' | 'hotWater' | 'onlyExtraction';
export const PCM_MODES: Readonly<Record<PcmMode, number>> = Object.freeze({
  hotExtraction: 0,
  hotWater: 1,
  onlyExtraction: 2,
});
/** Immediate work uses WorkMode, not the PcmMode indices used by appointments. */
export const PCM_WORK_MODES: Readonly<Record<PcmMode, number>> = Object.freeze({
  hotExtraction: 1,
  hotWater: 0,
  onlyExtraction: 2,
});
export interface Appointment {
  mode: number;
  hour: number;
  minute: number;
  tip: 'silent' | 'alarm';
  beepIndex: number;
  enabled: boolean;
}
export interface WorkParameters {
  pressure: number;
  soaking: number;
  standstill: number;
  extraction?: number;
}
export interface Command {
  readonly code: number;
  readonly payload: Uint8Array;
  readonly responseCode: number;
  readonly name: string;
}
function command(name: string, code: number, values: number[] = [], responseCode = code): Command {
  values.forEach((v) => {
    byte(v);
  });
  return { name, code, payload: Uint8Array.from(values), responseCode };
}
export const commands = {
  deviceInfo: () => command('deviceInfo', 0x08),
  deviceState: () => command('deviceState', 0x00),
  appointment: (_family: Family) => command('appointment', 0x24),
  todayCups: (_family: Family) => command('todayCups', 0x19),
  history: (clear = false) => command(clear ? 'clearHistory' : 'history', 0x06, [clear ? 1 : 0]),
  temperatureSettings: () => command('temperatureSettings', 0x15),
  workParameters: () => command('workParameters', 0x17),
  reset: () => command('reset', 0x20),
  temperature: (_family: Family, wireValue: number) =>
    command('setTemperature', 0x16, [byte(wireValue, 'temperature wire value')]),
  work: (_family: Family, enabled: boolean, mode?: PcmMode) => {
    if (typeof enabled !== 'boolean') {
      throw new TypeError('enabled must be boolean');
    }
    if (!mode || !Object.prototype.hasOwnProperty.call(PCM_MODES, mode)) {
      throw new TypeError('PCM mode is required');
    }
    return command('setWork', 0x02, [PCM_WORK_MODES[mode], enabled ? 1 : 0]);
  },
  setAppointment: (_family: Family, value: Appointment) => {
    integer(value.mode, 0, 2, 'appointment mode');
    integer(value.hour, 0, 23, 'hour');
    integer(value.minute, 0, 59, 'minute');
    byte(value.beepIndex, 'beepIndex');
    if (value.tip !== 'silent' && value.tip !== 'alarm') {
      throw new TypeError('Invalid tip');
    }
    if (typeof value.enabled !== 'boolean') {
      throw new TypeError('enabled must be boolean');
    }
    return command('setAppointment', 0x23, [
      value.mode,
      value.hour,
      value.minute,
      value.tip === 'alarm' ? 1 : 0,
      value.beepIndex,
      value.enabled ? 1 : 0,
    ]);
  },
  setWorkParameters: (value: WorkParameters, extended: boolean) => {
    const data = [value.pressure, value.soaking, value.standstill];
    if (extended) {
      if (value.extraction === undefined) {
        throw new TypeError('Extraction wire value required by this firmware');
      }
      data.push(value.extraction);
    } else if (value.extraction !== undefined) {
      throw new TypeError('This firmware uses three-byte work parameters');
    }
    return command('setWorkParameters', 0x18, data);
  },
  setTime: (date = new Date(), zone: 'local' | 'utc' = 'local') => {
    if (!Number.isFinite(date.getTime())) {
      throw new RangeError('Invalid date');
    }
    if (zone !== 'local' && zone !== 'utc') {
      throw new TypeError('Invalid clock zone');
    }
    const utc = zone === 'utc';
    const weekday = utc ? date.getUTCDay() : date.getDay();
    const year = utc ? date.getUTCFullYear() : date.getFullYear();
    integer(year, 2020, 2275, 'year');
    return command('setTime', 0x04, [
      weekday === 0 ? 7 : weekday,
      (utc ? date.getUTCMonth() : date.getMonth()) + 1,
      utc ? date.getUTCDate() : date.getDate(),
      year - 2020,
      utc ? date.getUTCHours() : date.getHours(),
      utc ? date.getUTCMinutes() : date.getMinutes(),
      utc ? date.getUTCSeconds() : date.getSeconds(),
    ]);
  },
};
/** Temperature setters use whole Fahrenheit on the wire; PCM status reports Celsius. */
export function temperatureToWire(value: number, unit: TemperatureUnit): number {
  if (!Number.isFinite(value)) {
    throw new RangeError('Temperature must be finite');
  }
  if (unit !== 'celsius' && unit !== 'fahrenheit') {
    throw new TypeError('Invalid temperature unit');
  }
  return byte(Math.round(unit === 'celsius' ? value * 1.8 + 32 : value), 'temperature');
}
/**
 * Device temperature bounds in the unit shown to the user. The original app rounds
 * Fahrenheit bounds to whole Celsius, so a 204°F maximum is selectable as 96°C and
 * encodes back to 205°F.
 */
export function temperatureRange(
  minWire: number,
  maxWire: number,
  unit: TemperatureUnit,
): { min: number; max: number } {
  if (unit === 'fahrenheit') {
    return { min: minWire, max: maxWire };
  }
  if (unit !== 'celsius') {
    throw new TypeError('Invalid temperature unit');
  }
  return {
    min: Math.round((minWire - 32) / 1.8),
    max: Math.round((maxWire - 32) / 1.8),
  };
}

/** Compare readback in the requested display unit, allowing whole-Celsius firmware normalization. */
export function temperatureMatchesWire(
  actualWire: number,
  requested: number,
  unit: TemperatureUnit,
): boolean {
  const expected = temperatureToWire(requested, unit);
  return (
    actualWire === expected ||
    (unit === 'celsius' && Math.round((actualWire - 32) / 1.8) === requested)
  );
}
