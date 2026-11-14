/** Independently implemented from HappyGo 1.0.6 ARM64 AOT evidence. */
export class ProtocolError extends Error {
  override name = 'ProtocolError';
  constructor(
    message: string,
    readonly reason: 'invalidData' | 'modelMismatch' | 'unknownUnit' = 'invalidData',
  ) {
    super(message);
  }
}
export function integer(value: number, min: number, max: number, name: string): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${name}: expected integer ${min}..${max}, got ${value}`);
  }
  return value;
}
export function byte(value: number, name = 'byte'): number {
  return integer(value, 0, 255, name);
}
export type Fragment = 0 | 1 | 2 | 3;
export interface Frame {
  command: number;
  payload: Uint8Array;
  fragment: Fragment;
  raw: Uint8Array;
}
export interface Message {
  command: number;
  payload: Uint8Array;
  frames: readonly Frame[];
}
export function encodeFrame(
  command: number,
  payload: ArrayLike<number> = [],
  sof = 0x7f,
  fragment: Fragment = 0,
): Uint8Array {
  byte(command, 'command');
  integer(sof, 0x7e, 0x7f, 'SOF');
  integer(fragment, 0, 3, 'fragment');
  const size = integer(payload.length + 5, 5, 4096, 'frame length');
  const frame = new Uint8Array(size);
  frame.set([sof, (size >> 8) | (fragment << 6), size & 255, 0, command]);
  for (let i = 0; i < payload.length; i++) {
    frame[i + 5] = byte(payload[i], `payload[${i}]`);
  }
  frame[3] = checksum(frame);
  return frame;
}
export function checksum(frame: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) {
    if (i !== 3) {
      sum = (sum + frame[i]) & 255;
    }
  }
  return sum;
}
/** Notification boundary independent, checksum checked, corruption resynchronizing. */
export class FrameDecoder {
  private buffer: number[] = [];
  constructor(private readonly onError: (error: ProtocolError) => void = () => {}) {}
  reset(): void {
    this.buffer = [];
  }
  push(chunk: Uint8Array): Frame[] {
    const output: Frame[] = [];
    // Process incrementally so a malicious/large notification cannot grow the buffer without bound.
    for (const value of chunk) {
      this.buffer.push(value);
      while (this.buffer.length) {
        if (this.buffer[0] !== 0x7e) {
          this.buffer.shift();
          continue;
        }
        if (this.buffer.length < 5) {
          break;
        }
        const size = ((this.buffer[1] & 0x3f) << 8) | this.buffer[2];
        if (size < 5 || size > 4096) {
          this.buffer.shift();
          this.onError(new ProtocolError('Invalid frame length'));
          continue;
        }
        if (this.buffer.length < size) {
          break;
        }
        const raw = Uint8Array.from(this.buffer.slice(0, size));
        if (checksum(raw) !== raw[3]) {
          this.buffer.shift();
          this.onError(new ProtocolError('Invalid frame checksum'));
          continue;
        }
        this.buffer.splice(0, size);
        output.push({
          command: raw[4],
          payload: raw.slice(5),
          fragment: (raw[1] >> 6) as Fragment,
          raw,
        });
      }
    }
    return output;
  }
}
/** Separate from ATT/notification splitting. Per-command accumulators avoid mixing history and info. */
export class MessageAssembler {
  private pending = new Map<number, { frames: Frame[]; size: number; time: number }>();
  constructor(
    private readonly maxBytes = 65536,
    private readonly expiryMs = 5000,
  ) {}
  reset(): void {
    this.pending.clear();
  }
  push(frame: Frame, now = Date.now()): Message | undefined {
    for (const [cmd, value] of this.pending) {
      if (now - value.time > this.expiryMs) {
        this.pending.delete(cmd);
      }
    }
    if (frame.fragment === 0) {
      this.pending.delete(frame.command);
      return { command: frame.command, payload: frame.payload.slice(), frames: [frame] };
    }
    if (frame.fragment === 1) {
      this.pending.set(frame.command, { frames: [], size: 0, time: now });
    }
    const part = this.pending.get(frame.command);
    if (!part) {
      throw new ProtocolError('Orphan middle/last fragment');
    }
    part.size += frame.payload.length;
    if (part.size > this.maxBytes) {
      this.pending.delete(frame.command);
      throw new ProtocolError('Reassembled message too large');
    }
    part.time = now;
    part.frames.push(frame);
    if (frame.fragment !== 3) {
      return undefined;
    }
    this.pending.delete(frame.command);
    const payload = new Uint8Array(part.size);
    let offset = 0;
    for (const f of part.frames) {
      payload.set(f.payload, offset);
      offset += f.payload.length;
    }
    return { command: frame.command, payload, frames: part.frames };
  }
}
export function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (x) => x.toString(16).padStart(2, '0')).join(' ');
}
