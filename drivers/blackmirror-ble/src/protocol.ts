export class ProtocolError extends Error {
  override name = 'ProtocolError';
  constructor(
    message: string,
    readonly reason: 'invalidData' | 'modelMismatch' | 'unknownUnit' = 'invalidData',
  ) {
    super(message);
  }
}
export interface Frame {
  op: number;
  command: number;
  payload: Uint8Array;
}
export function integer(value: number, min: number, max: number, name: string): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${name}: expected integer ${min}..${max}`);
  }
  return value;
}
export function crc16(data: Uint8Array): number {
  let crc = 0xffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xa001 : 0);
    }
  }
  return crc & 0xffff;
}
export function encodeFrame(
  op: 2 | 3,
  command: number,
  payload: Uint8Array = new Uint8Array(),
): Uint8Array {
  integer(op, 2, 3, 'op');
  integer(command, 0, 255, 'command');
  integer(payload.length, 0, 1024, 'payload length');
  if (op === 2 && payload.length) {
    throw new ProtocolError('Query cannot contain payload');
  }
  const data = new Uint8Array(payload.length + 8);
  data.set([0xa5, 0x5a, op, command, payload.length >>> 8, payload.length & 255]);
  data.set(payload, 6);
  const crc = crc16(data.subarray(0, -2));
  data[data.length - 2] = crc >>> 8;
  data[data.length - 1] = crc & 255;
  return data;
}
export function decodeFrame(data: Uint8Array): Frame {
  if (data.length < 8 || data[0] !== 0xa5 || data[1] !== 0x5a) {
    throw new ProtocolError('Invalid frame header');
  }
  const length = data[4] * 256 + data[5];
  if (length > 1024 || data.length !== length + 8) {
    throw new ProtocolError('Invalid frame length');
  }
  if (crc16(data.subarray(0, -2)) !== data[data.length - 2] * 256 + data[data.length - 1]) {
    throw new ProtocolError('CRC mismatch');
  }
  return { op: data[2], command: data[3], payload: data.slice(6, -2) };
}
/** Bounded stream decoder; strict CRC also for DOT. A partial frame expires after 5 seconds. */
export class FrameDecoder {
  private buffer: number[] = [];
  private since = 0;
  constructor(
    private readonly onError: (error: ProtocolError) => void = () => {},
    private readonly now: () => number = Date.now,
  ) {}
  reset(): void {
    this.buffer = [];
    this.since = 0;
  }
  push(data: Uint8Array): Frame[] {
    const frames: Frame[] = [];
    if (this.buffer.length && this.now() - this.since > 5000) {
      this.reset();
      this.onError(new ProtocolError('Partial frame expired'));
    }
    for (const byte of data) {
      if (!this.buffer.length) {
        this.since = this.now();
      }
      this.buffer.push(byte);
      while (this.buffer.length) {
        if (this.buffer[0] !== 0xa5 || (this.buffer.length >= 2 && this.buffer[1] !== 0x5a)) {
          this.buffer.shift();
          this.since = this.now();
          continue;
        }
        if (this.buffer.length < 6) {
          break;
        }
        const length = this.buffer[4] * 256 + this.buffer[5];
        if (length > 1024) {
          this.buffer.shift();
          this.since = this.now();
          this.onError(new ProtocolError('Payload exceeds 1024 bytes'));
          continue;
        }
        if (this.buffer.length < length + 8) {
          break;
        }
        try {
          frames.push(decodeFrame(Uint8Array.from(this.buffer.slice(0, length + 8))));
          this.buffer.splice(0, length + 8);
        } catch (error) {
          this.buffer.shift();
          this.onError(error instanceof ProtocolError ? error : new ProtocolError(String(error)));
        }
        this.since = this.now();
      }
    }
    return frames;
  }
}
/** Hermes compatible UTF-8 without Buffer/TextEncoder. Reject malformed surrogates. */
export function encodeText(value: string): Uint8Array {
  const text = encodeURIComponent(value);
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '%') {
      out.push(Number.parseInt(text.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      out.push(text.charCodeAt(i));
    }
  }
  return Uint8Array.from(out);
}
export function decodeText(value: Uint8Array): string {
  try {
    return decodeURIComponent(
      Array.from(value, (byte) => `%${byte.toString(16).padStart(2, '0')}`).join(''),
    ).replace(/\0/g, '');
  } catch {
    throw new ProtocolError('Invalid UTF-8');
  }
}
