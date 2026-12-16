/** Independently implemented from community reverse-engineered protocol facts. */
export class ProtocolError extends Error {
  override name = 'ProtocolError';
  constructor(
    message: string,
    readonly reason:
      | 'invalidData'
      | 'invalidLength'
      | 'invalidHeader'
      | 'invalidSign'
      | 'invalidDigits'
      | 'unknownUnit' = 'invalidData',
  ) {
    super(message);
  }
}
export const COMMANDS = Object.freeze({
  tare: 0x54,
  startTimer: 0x52,
  pauseTimer: 0x53,
  resetTimer: 0x43,
  toggleTimer: 0x42,
  togglePrecision: 0x44,
  toggleUnit: 0x55,
  setWeightTimerMode: 0x32,
} as const);
export type CommandName = keyof typeof COMMANDS;
export type CommandLetter = 'T' | 'R' | 'S' | 'C' | 'B' | 'D' | 'U' | '2';
const COMMAND_LETTERS: Readonly<Record<CommandLetter, number>> = Object.freeze({
  T: 0x54,
  R: 0x52,
  S: 0x53,
  C: 0x43,
  B: 0x42,
  D: 0x44,
  U: 0x55,
  '2': 0x32,
});
/** Commands are a single ASCII byte written to FFE1; there is no protocol ACK. */
export function encodeCommand(command: CommandName | CommandLetter | number): Uint8Array {
  let code: number;
  if (typeof command === 'number') {
    if (!Number.isInteger(command) || command < 0 || command > 0x7f) {
      throw new RangeError('Command must be a single ASCII byte');
    }
    code = command;
  } else if (typeof command === 'string') {
    if (Object.prototype.hasOwnProperty.call(COMMANDS, command)) {
      code = COMMANDS[command as CommandName];
    } else if (Object.prototype.hasOwnProperty.call(COMMAND_LETTERS, command)) {
      code = COMMAND_LETTERS[command as CommandLetter];
    } else {
      throw new TypeError(`Unknown command: ${command}`);
    }
  } else {
    throw new TypeError('Invalid command');
  }
  return Uint8Array.of(code);
}
