import { encodeCommand, integer } from './protocol';

export const COMMAND_CODES = Object.freeze({
  tare: 0x01,
  setBeepLevel: 0x02,
  setAutoOffMinutes: 0x03,
  startTimer: 0x04,
  pauseTimer: 0x05,
  resetTimer: 0x06,
  tareAndStartTimer: 0x07,
  setFlowSmoothing: 0x08,
  getFirmwareVersion: 0x0a,
  setPowderWeight: 0x0d,
  requestShutdown: 0x15,
  resetAutoOffCountdown: 0x25,
} as const);

const pauseTimer = () => encodeCommand(COMMAND_CODES.pauseTimer);

/** Pure command builders. Every checksum is computed from the documented XOR rule. */
export const commands = Object.freeze({
  tare: () => encodeCommand(COMMAND_CODES.tare),
  setBeepLevel: (level: number, maxLevel = 3) => {
    integer(maxLevel, 0, 5, 'maximum beep level');
    return encodeCommand(COMMAND_CODES.setBeepLevel, 0, integer(level, 0, maxLevel, 'beep level'));
  },
  setAutoOffMinutes: (minutes: number) =>
    encodeCommand(COMMAND_CODES.setAutoOffMinutes, 0, integer(minutes, 5, 30, 'auto-off minutes')),
  startTimer: () => encodeCommand(COMMAND_CODES.startTimer),
  pauseTimer,
  stopTimer: pauseTimer,
  resetTimer: () => encodeCommand(COMMAND_CODES.resetTimer),
  tareAndStartTimer: () => encodeCommand(COMMAND_CODES.tareAndStartTimer),
  setFlowSmoothing: (enabled: boolean) => {
    if (typeof enabled !== 'boolean') {
      throw new TypeError('flow smoothing: expected boolean');
    }
    return encodeCommand(COMMAND_CODES.setFlowSmoothing, enabled ? 1 : 0, 0);
  },
  getFirmwareVersion: () => encodeCommand(COMMAND_CODES.getFirmwareVersion),
  setPowderWeight: (grams: number) => {
    if (typeof grams !== 'number') {
      throw new TypeError('powder weight: expected number');
    }
    if (!Number.isFinite(grams) || grams < 0.1 || grams > 999.9) {
      throw new RangeError('powder weight: expected 0.1..999.9 g');
    }
    // Official command table encodes grams * 10 as uint16 BE (0.1 g wire granularity).
    const tenths = Math.round(grams * 10);
    if (tenths < 1 || tenths > 9999) {
      throw new RangeError('powder weight: expected 0.1..999.9 g');
    }
    return encodeCommand(COMMAND_CODES.setPowderWeight, (tenths >> 8) & 0xff, tenths & 0xff);
  },
  requestShutdown: () => encodeCommand(COMMAND_CODES.requestShutdown),
  resetAutoOffCountdown: () => encodeCommand(COMMAND_CODES.resetAutoOffCountdown),
});
