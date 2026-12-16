/** Independently implemented from the official BOOKOO Themis Ultra protocol documentation. */
export const FRAME_LENGTH = 20;
export const COMMAND_LENGTH = 6;
export const FRAME_HEADER = 0x03;
export const COMMAND_TYPE = 0x0a;

export type ProtocolErrorReason =
  | 'invalidLength'
  | 'invalidHeader'
  | 'checksumMismatch'
  | 'invalidSign'
  | 'invalidBattery'
  | 'invalidState'
  | 'invalidPayload';

export class ProtocolError extends Error {
  override name = 'ProtocolError';
  constructor(
    message: string,
    readonly reason: ProtocolErrorReason = 'invalidPayload',
  ) {
    super(message);
  }
}

export function integer(value: number, min: number, max: number, name: string): number {
  if (typeof value !== 'number') {
    throw new TypeError(`${name}: expected number`);
  }
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${name}: expected integer ${min}..${max}`);
  }
  return value;
}

export function byte(value: number, name = 'byte'): number {
  return integer(value, 0, 255, name);
}

/** XOR checksum over a byte range. All BOOKOO frames use XOR, not a CRC. */
export function xorChecksum(bytes: ArrayLike<number>, start = 0, end = bytes.length): number {
  let result = 0;
  for (let i = start; i < end; i++) {
    result ^= bytes[i] & 0xff;
  }
  return result & 0xff;
}

export interface Frame {
  /** Frame type byte at offset 1. */
  readonly type: number;
  /** Payload bytes at offsets 2..18 (17 bytes). */
  readonly payload: Uint8Array;
  /** Full 20-byte frame snapshot including header and checksum. */
  readonly raw: Uint8Array;
}

export function decodeFrame(data: Uint8Array): Frame {
  if (!(data instanceof Uint8Array)) {
    throw new TypeError('Expected Uint8Array frame');
  }
  if (data.length !== FRAME_LENGTH) {
    throw new ProtocolError(
      `Expected ${FRAME_LENGTH}-byte frame, got ${data.length}`,
      'invalidLength',
    );
  }
  if (data[0] !== FRAME_HEADER) {
    throw new ProtocolError('Invalid frame header', 'invalidHeader');
  }
  const expected = xorChecksum(data, 0, FRAME_LENGTH - 1);
  if (data[FRAME_LENGTH - 1] !== expected) {
    throw new ProtocolError('Frame checksum mismatch', 'checksumMismatch');
  }
  const raw = data.slice();
  return { type: raw[1], payload: raw.slice(2, FRAME_LENGTH - 1), raw };
}

export function encodeFrame(type: number, payload: ArrayLike<number> = []): Uint8Array {
  byte(type, 'type');
  if (payload.length > FRAME_LENGTH - 3) {
    throw new RangeError(`Payload exceeds ${FRAME_LENGTH - 3} bytes`);
  }
  const frame = new Uint8Array(FRAME_LENGTH);
  frame[0] = FRAME_HEADER;
  frame[1] = type;
  for (let i = 0; i < payload.length; i++) {
    frame[2 + i] = byte(payload[i], `payload[${i}]`);
  }
  frame[FRAME_LENGTH - 1] = xorChecksum(frame, 0, FRAME_LENGTH - 1);
  return frame;
}

/** Command frame: [0x03, 0x0A, command, data1, data2, XOR(first five bytes)]. */
export function encodeCommand(command: number, data1 = 0, data2 = 0): Uint8Array {
  const frame = new Uint8Array(COMMAND_LENGTH);
  frame[0] = FRAME_HEADER;
  frame[1] = COMMAND_TYPE;
  frame[2] = byte(command, 'command');
  frame[3] = byte(data1, 'data1');
  frame[4] = byte(data2, 'data2');
  frame[5] = xorChecksum(frame, 0, COMMAND_LENGTH - 1);
  return frame;
}

export function decodeCommand(data: Uint8Array): {
  command: number;
  data1: number;
  data2: number;
} {
  if (!(data instanceof Uint8Array)) {
    throw new TypeError('Expected Uint8Array command frame');
  }
  if (data.length !== COMMAND_LENGTH) {
    throw new ProtocolError(
      `Expected ${COMMAND_LENGTH}-byte command frame, got ${data.length}`,
      'invalidLength',
    );
  }
  if (data[0] !== FRAME_HEADER || data[1] !== COMMAND_TYPE) {
    throw new ProtocolError('Invalid command header', 'invalidHeader');
  }
  if (data[5] !== xorChecksum(data, 0, COMMAND_LENGTH - 1)) {
    throw new ProtocolError('Command checksum mismatch', 'checksumMismatch');
  }
  return { command: data[2], data1: data[3], data2: data[4] };
}
