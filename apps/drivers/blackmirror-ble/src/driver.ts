import { type DriverClock, systemClock } from './clock';
import {
  type ModelId,
  type ModelProfile,
  modelFromFirmware,
  profile,
  type WeightUnit,
} from './models';
import {
  decodeText,
  encodeFrame,
  encodeText,
  type Frame,
  FrameDecoder,
  integer,
  ProtocolError,
} from './protocol';
import {
  type Measurement,
  parseLegacyMeasurement,
  parseResponse,
  type Response,
} from './responses';
import type { BleTransport, Unsubscribe } from './transport';

export class DisconnectedError extends Error {
  override name = 'DisconnectedError';
}
export class CommandTimeoutError extends Error {
  override name = 'CommandTimeoutError';
}
export class DeviceRejectedError extends Error {
  override name = 'DeviceRejectedError';
  constructor(readonly code: number) {
    super(`Device rejected command: ${code}`);
  }
}
export type LegacySensor = 'total' | 'down' | 'up';
export interface ScaleSample {
  model: ModelId;
  generation: number;
  receivedAtMonotonicMs: number;
  source: LegacySensor | null;
  weightGrams: number | null;
  flowGramsPerSecond: number | null;
  measurement: Measurement;
}
export interface CommandResult {
  command: string;
  /** Legacy and terminal commands have no confirmed protocol ACK. */
  confirmation: 'protocol' | 'transport';
  response?: Response;
}
export interface DeviceInfo {
  manufacturer: string;
  modelName: string;
  serial: string;
  firmware: string;
}
export type DriverEvent =
  | { type: 'connection'; connected: boolean }
  | { type: 'ready'; ready: boolean }
  | { type: 'measurement'; sample: ScaleSample }
  | { type: 'response'; frame: Frame; response: Response }
  | { type: 'tx'; command: string; data: Uint8Array }
  | { type: 'error'; error: Error };
export interface DriverOptions {
  timeoutMs?: number;
  /** Conservative command pacing; 100ms by default, no automatic mutation retries. Queries are
   *  resent once after 1500ms of silence, mirroring the original command queue. */
  minWriteGapMs?: number;
  legacySensor?: LegacySensor;
  /** Must return monotonic milliseconds. Defaults to performance.now(). */
  now?: () => number;
  /** Timer source for deterministic tests; defaults to the host clock. */
  clock?: DriverClock;
}
interface Pending {
  op: number;
  code: number;
  resolve: (response: Response | undefined) => void;
  reject: (error: Error) => void;
}
const asError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));
/** Original queue response wait: 1500ms per attempt, queries resend once. */
const RESPONSE_WAIT_MS = 1500;

/** One instance per device. Connect then initialize before mutation commands. */
export class BlackMirrorDriver {
  private modelProfile: ModelProfile;
  private detectingModel = false;
  get model(): ModelProfile {
    return this.modelProfile;
  }
  private listeners = new Set<(event: DriverEvent) => void>();
  private connected = false;
  private ready = false;
  private opening = false;
  private initializing = false;
  private generation = 0;
  private unsubscribe?: Unsubscribe;
  private decoder: FrameDecoder;
  private pending?: Pending;
  private closing: Promise<void> = Promise.resolve();
  private tail: Promise<unknown> = Promise.resolve();
  private lastWrite = -Infinity;
  private lastSampleTime = -Infinity;
  private unit: WeightUnit | null = null;
  private unitTransition = false;
  private latest?: ScaleSample;
  private sensor?: LegacySensor;
  private readonly timeoutMs: number;
  private readonly gapMs: number;
  private readonly now: () => number;
  private readonly clock: DriverClock;
  constructor(
    readonly transport: BleTransport,
    model: ModelId,
    options: DriverOptions = {},
  ) {
    this.modelProfile = profile(model);
    if (transport.model !== undefined && transport.model !== model) {
      throw new Error('Transport/driver model mismatch');
    }
    this.timeoutMs = options.timeoutMs ?? 5000;
    this.gapMs = options.minWriteGapMs ?? 100;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new RangeError('Invalid timeoutMs');
    }
    if (!Number.isFinite(this.gapMs) || this.gapMs < 0) {
      throw new RangeError('Invalid minWriteGapMs');
    }
    this.clock = options.clock ?? systemClock;
    this.now = options.now ?? (() => this.clock.now());
    if (!Number.isFinite(this.now())) {
      throw new TypeError('Invalid monotonic clock');
    }
    if (options.legacySensor !== undefined) {
      this.selectLegacySensor(options.legacySensor);
    }
    this.decoder = new FrameDecoder(
      (error) => this.emit({ type: 'error', error }),
      this.now,
      this.model.rxCrc,
    );
  }
  get isConnected(): boolean {
    return this.connected;
  }
  get isReady(): boolean {
    return this.ready && !this.unitTransition && this.unit !== null;
  }
  get weightUnit(): WeightUnit | null {
    return this.unit;
  }
  get sample(): ScaleSample | undefined {
    return this.latest
      ? { ...this.latest, measurement: { ...this.latest.measurement } }
      : undefined;
  }
  selectLegacySensor(sensor: LegacySensor): void {
    if (this.model.family !== 'legacy') {
      throw new Error('Legacy-only sensor selection');
    }
    if (sensor !== 'total' && sensor !== 'down' && sensor !== 'up') {
      throw new TypeError('Invalid sensor');
    }
    this.sensor = sensor;
    this.latest = undefined;
  }
  onEvent(listener: (event: DriverEvent) => void): Unsubscribe {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private emit(event: DriverEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        /* Consumer owns errors. */
      }
    }
  }
  private checkSession(generation: number): void {
    if (!this.connected || generation !== this.generation) {
      throw new DisconnectedError('Session ended');
    }
  }
  private requireReady(): void {
    if (!this.isReady) {
      throw new Error('Call initialize() and confirm unit first');
    }
  }
  private modern(): void {
    if (this.model.family === 'legacy') {
      throw new Error('2025-only operation');
    }
  }
  async connect(): Promise<void> {
    if (this.opening) {
      throw new Error('Connection in progress');
    }
    if (this.connected) {
      return;
    }
    this.opening = true;
    const generation = ++this.generation;
    try {
      await this.closing;
      if (generation !== this.generation) {
        throw new DisconnectedError('Connection cancelled');
      }
      await this.transport.open();
      if (generation !== this.generation) {
        throw new DisconnectedError('Connection cancelled');
      }
      this.decoder.reset();
      this.lastWrite = -Infinity;
      this.lastSampleTime = -Infinity;
      this.connected = true;
      this.ready = false;
      this.latest = undefined;
      this.unit = this.model.family === 'legacy' ? 'g' : null;
      this.unsubscribe = this.transport.subscribe(
        (data) => {
          if (generation === this.generation && this.connected) {
            this.receive(data);
          }
        },
        (error) => {
          if (generation === this.generation) {
            this.fail(error);
          }
        },
      );
      this.checkSession(generation);
      this.emit({ type: 'connection', connected: true });
      this.checkSession(generation);
    } catch (error) {
      this.invalidate(asError(error));
      await this.transport.close().catch(() => {});
      throw error;
    } finally {
      this.opening = false;
    }
  }
  private invalidate(error: Error): void {
    ++this.generation;
    this.connected = false;
    this.ready = false;
    this.unit = null;
    this.unitTransition = false;
    this.latest = undefined;
    this.decoder.reset();
    const unsubscribe = this.unsubscribe;
    this.unsubscribe = undefined;
    try {
      unsubscribe?.();
    } catch {
      /* Close still releases native subscriptions. */
    }
    const pending = this.pending;
    this.pending = undefined;
    pending?.reject(error);
    this.emit({ type: 'ready', ready: false });
    this.emit({ type: 'connection', connected: false });
  }
  private fail(error: Error): void {
    // Reserve cleanup before events; listeners may immediately call connect().
    this.closing = this.closing
      .catch(() => {})
      .then(() => this.transport.close())
      .catch(() => {});
    this.invalidate(error);
    this.emit({ type: 'error', error });
  }
  /** Native connection close only. Never destroys the shared manager or other devices. */
  async disconnect(): Promise<void> {
    const closing = this.closing.catch(() => {}).then(() => this.transport.close());
    this.closing = closing.catch(() => {});
    this.invalidate(new DisconnectedError('Disconnected'));
    await closing;
  }
  private publishMeasurement(measurement: Measurement): void {
    const receivedAtMonotonicMs = this.now();
    if (!Number.isFinite(receivedAtMonotonicMs) || receivedAtMonotonicMs < this.lastSampleTime) {
      throw new ProtocolError('Measurement clock moved backwards');
    }
    this.lastSampleTime = receivedAtMonotonicMs;
    const source = this.model.family === 'legacy' ? (this.sensor ?? null) : 'total';
    const factor = measurement.unit === 'oz' ? 28.349523125 : 1;
    const weight =
      source === 'down'
        ? measurement.downGrams
        : source === 'up'
          ? measurement.upGrams
          : source === 'total'
            ? measurement.weight
            : null;
    this.latest = {
      model: this.model.id,
      generation: this.generation,
      receivedAtMonotonicMs,
      source,
      weightGrams: weight === null ? null : weight * factor,
      flowGramsPerSecond: measurement.flow === null ? null : measurement.flow * factor,
      measurement: { ...measurement },
    };
    this.emit({ type: 'measurement', sample: this.sample as ScaleSample });
  }
  private receive(data: Uint8Array): void {
    try {
      if (this.model.family === 'legacy') {
        this.publishMeasurement(parseLegacyMeasurement(data));
        return;
      }
      const generation = this.generation;
      for (const frame of this.decoder.push(data)) {
        if (!this.connected || generation !== this.generation) {
          return;
        }
        try {
          const response = parseResponse(frame, this.unitTransition ? null : this.unit);
          if (
            response.kind === 'model' &&
            this.detectingModel &&
            response.model &&
            profile(response.model).family === '2025'
          ) {
            this.modelProfile = profile(response.model);
            this.decoder.setCrcPolicy(this.model.rxCrc);
            this.detectingModel = false;
          }
          if (response.kind === 'model' && response.model !== this.model.id) {
            this.fail(
              new ProtocolError(
                `Selected ${this.model.id}, device reports ${response.name}`,
                'modelMismatch',
              ),
            );
            return;
          }
          if (response.kind === 'unit' && !this.unitTransition) {
            this.unit = response.unit;
            this.latest = undefined;
          }
          const pending = this.pending;
          if (pending && pending.op === frame.op && pending.code === frame.command) {
            if (response.kind === 'ack' && !response.accepted) {
              pending.reject(new DeviceRejectedError(response.code));
            } else {
              pending.resolve(
                response.kind === 'unknown'
                  ? { ...response, payload: response.payload.slice() }
                  : { ...response },
              );
            }
          }
          if (response.kind === 'measurement') {
            this.publishMeasurement(response);
          }
          if (!this.connected || generation !== this.generation) {
            return;
          }
          this.emit({
            type: 'response',
            frame: { ...frame, payload: frame.payload.slice() },
            response,
          });
        } catch (error) {
          this.emit({ type: 'error', error: asError(error) });
        }
      }
    } catch (error) {
      this.emit({ type: 'error', error: asError(error) });
    }
  }
  /** Cancels pending native work logically; late callbacks cannot modify a new session. */
  private enqueue<T>(task: (generation: number) => Promise<T>): Promise<T> {
    const generation = this.generation;
    const result = this.tail.then(async () => {
      this.checkSession(generation);
      let cancel!: (error: Error) => void;
      const cancelled = new Promise<never>((_, reject) => {
        cancel = reject;
      });
      const oldPending = this.pending;
      if (oldPending) {
        throw new Error('Internal concurrent command');
      }
      // This guard also cancels standard reads and legacy writes with no wire ACK.
      const guard: Pending = { op: -1, code: -1, resolve: () => {}, reject: cancel };
      this.pending = guard;
      const timer = this.clock.setTimeout(() => {
        if (generation === this.generation) {
          this.fail(new CommandTimeoutError('Command timed out; reconnect required'));
        }
      }, this.timeoutMs);
      try {
        return await Promise.race([Promise.resolve().then(() => task(generation)), cancelled]);
      } finally {
        this.clock.clearTimeout(timer);
        if (generation === this.generation) {
          this.pending = undefined;
        }
      }
    });
    this.tail = result.catch(() => {});
    return result;
  }
  private execute(
    name: string,
    command: number,
    payload?: Uint8Array,
    terminal = false,
  ): Promise<CommandResult> {
    const legacy = this.model.family === 'legacy';
    const op = payload === undefined ? 2 : 3;
    if (legacy && payload === undefined) {
      throw new Error('Legacy protocol has no query frame');
    }
    const data = legacy
      ? Uint8Array.from([command, ...(payload ?? [])])
      : encodeFrame(op, command, payload);
    return this.enqueue(async (generation) => {
      const wait = this.gapMs - (this.now() - this.lastWrite);
      if (wait > 0) {
        await this.clock.sleep(wait);
      }
      this.checkSession(generation);
      const guard = this.pending as Pending;
      let resolve!: (response: Response | undefined) => void;
      let reject!: (error: Error) => void;
      const reply = new Promise<Response | undefined>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      // The reply can reject while the transport write is still pending; consume
      // that rejection here. `await reply` below still rethrows it.
      reply.catch(() => {});
      const pending: Pending = {
        op,
        code: command,
        resolve,
        reject: (error) => {
          reject(error);
          guard.reject(error);
        },
      };
      this.pending = pending;
      this.lastWrite = this.now();
      this.emit({ type: 'tx', command: name, data: data.slice() });
      const send = (): Promise<void> =>
        Promise.resolve()
          .then(() => {
            this.checkSession(generation);
            return this.transport.write(data);
          })
          .catch((error) => {
            if (generation === this.generation && !(error instanceof DisconnectedError)) {
              this.fail(asError(error));
            }
            throw error;
          });
      if (legacy || terminal) {
        resolve(undefined);
      }
      try {
        if (op === 2 && !legacy) {
          // Mirror the original queue: a query waits 1500ms after the transport
          // write and is resent once when no answer arrived. Matching stays by
          // op and command, so a late first-attempt answer resolves this query
          // instead of leaking into a later command. The session-level guard
          // still ends the session when every attempt stays unanswered.
          let cancelAttempt = (): void => {};
          try {
            const attempt = new Promise<boolean>((res) => {
              const timer = this.clock.setTimeout(() => res(false), RESPONSE_WAIT_MS);
              cancelAttempt = () => {
                this.clock.clearTimeout(timer);
                res(false);
              };
            });
            const answered = await Promise.race([
              send().then(() => reply.then(() => true)),
              attempt,
            ]);
            if (!answered) {
              this.checkSession(generation);
              this.lastWrite = this.now();
              this.emit({ type: 'tx', command: name, data: data.slice() });
              await send();
            }
          } finally {
            cancelAttempt();
          }
        } else {
          await send();
        }
        this.checkSession(generation);
        const response = await reply;
        return {
          command: name,
          confirmation: legacy || terminal ? 'transport' : 'protocol',
          response,
        };
      } finally {
        if (this.pending === pending) {
          this.pending = guard;
        }
      }
    });
  }
  private query(command: number, name: string): Promise<CommandResult> {
    this.modern();
    return this.execute(name, command);
  }
  private write(
    name: string,
    modernCode: number,
    payload: Uint8Array,
    legacyCode?: number,
    legacyPayload = payload,
  ): Promise<CommandResult> {
    this.requireReady();
    if (this.model.family === 'legacy') {
      if (legacyCode === undefined) {
        throw new Error('Unsupported legacy operation');
      }
      return this.execute(name, legacyCode, legacyPayload);
    }
    return this.execute(name, modernCode, payload);
  }
  async getModel(): Promise<CommandResult> {
    return this.query(0x13, 'getModel');
  }
  async getUnit(): Promise<CommandResult> {
    return this.query(6, 'getUnit');
  }
  async getBattery(): Promise<CommandResult> {
    return this.query(5, 'getBattery');
  }
  async getTimer(): Promise<CommandResult> {
    return this.query(2, 'getTimer');
  }
  async getMode(): Promise<CommandResult> {
    return this.query(8, 'getMode');
  }
  async getName(): Promise<CommandResult> {
    return this.query(0xc, 'getName');
  }
  async getFirmware(): Promise<CommandResult> {
    return this.query(0x10, 'getFirmware');
  }
  async getSerial(): Promise<CommandResult> {
    return this.query(0x12, 'getSerial');
  }
  async getPrecision(): Promise<CommandResult> {
    return this.query(0x18, 'getPrecision');
  }
  async getSound(): Promise<CommandResult> {
    if (!this.model.hasScreen) {
      throw new Error('Sound control not exposed for DOT');
    }
    return this.query(7, 'getSound');
  }
  async getStandby(): Promise<CommandResult> {
    return this.query(0x16, 'getStandby');
  }
  async getSensitivity(): Promise<CommandResult> {
    return this.query(0x17, 'getSensitivity');
  }
  async getPowderControl(): Promise<CommandResult> {
    return this.query(4, 'getPowderControl');
  }
  async getSaturation(): Promise<CommandResult> {
    if (!this.model.saturation) {
      throw new Error('ESPRO-only operation');
    }
    return this.query(9, 'getSaturation');
  }
  async getBrightness(): Promise<CommandResult> {
    if (!this.model.brightness) {
      throw new Error('ESPRO-only operation');
    }
    return this.query(0x25, 'getBrightness');
  }
  /** Legacy 180A reads; strict TES08 model verification during initialize(). */
  async getDeviceInfo(): Promise<DeviceInfo> {
    if (this.model.family !== 'legacy') {
      throw new Error('Use getModel/getFirmware/getSerial for 2025 models');
    }
    const read = this.transport.read?.bind(this.transport);
    if (!read) {
      throw new Error('Legacy initialization requires transport.read');
    }
    const fields: string[] = [];
    const generation = this.generation;
    for (const id of ['2a29', '2a24', '2a25', '2a26']) {
      fields.push(
        await this.enqueue(async (current) => {
          this.checkSession(current);
          const data = await read(
            '0000180a-0000-1000-8000-00805f9b34fb',
            `0000${id}-0000-1000-8000-00805f9b34fb`,
          );
          this.checkSession(current);
          return decodeText(data);
        }),
      );
      this.checkSession(generation);
    }
    return {
      manufacturer: fields[0],
      modelName: fields[1],
      serial: fields[2],
      firmware: fields[3],
    };
  }
  async initialize(
    options: { detectModel?: boolean; onIdentified?: () => void | Promise<void> } = {},
  ): Promise<void> {
    if (this.initializing) {
      throw new Error('Initialization in progress');
    }
    this.checkSession(this.generation);
    this.initializing = true;
    this.ready = false;
    const generation = this.generation;
    try {
      if (this.model.family === 'legacy') {
        const info = await this.getDeviceInfo();
        this.checkSession(generation);
        if (modelFromFirmware(info.modelName) !== this.model.id) {
          throw new ProtocolError(`Expected TES08, received ${info.modelName}`, 'modelMismatch');
        }
        await options.onIdentified?.();
        this.checkSession(generation);
      } else {
        this.detectingModel = options.detectModel ?? false;
        await this.getModel();
        this.checkSession(generation);
        await options.onIdentified?.();
        this.checkSession(generation);
        const result = await this.getUnit();
        this.checkSession(generation);
        if (result.response?.kind !== 'unit' || !result.response.unit) {
          throw new ProtocolError('Unknown device unit', 'unknownUnit');
        }
        await this.getBattery();
        this.checkSession(generation);
        await this.getTimer();
        this.checkSession(generation);
        await this.getMode();
        this.checkSession(generation);
        await this.getPrecision();
        this.checkSession(generation);
      }
      this.ready = true;
      this.emit({ type: 'ready', ready: true });
      this.checkSession(generation);
    } catch (error) {
      if (generation === this.generation) {
        this.fail(asError(error));
      }
      throw error;
    } finally {
      this.detectingModel = false;
      this.initializing = false;
    }
  }
  async tare(): Promise<CommandResult> {
    return this.write('tare', 0xd, Uint8Array.of(0, 0), 0, new Uint8Array());
  }
  async startTimer(): Promise<CommandResult> {
    return this.write('startTimer', 2, Uint8Array.of(1), 8, new Uint8Array());
  }
  async pauseTimer(): Promise<CommandResult> {
    return this.write('pauseTimer', 2, Uint8Array.of(2), 9, new Uint8Array());
  }
  async resetTimer(): Promise<CommandResult> {
    return this.write('resetTimer', 2, Uint8Array.of(3), 10, new Uint8Array());
  }
  async setUnit(unit: WeightUnit): Promise<CommandResult> {
    this.modern();
    this.requireReady();
    if (unit !== 'g' && unit !== 'oz') {
      throw new TypeError('Invalid unit');
    }
    const generation = this.generation;
    this.unitTransition = true;
    this.unit = null;
    this.latest = undefined;
    try {
      const result = await this.execute('setUnit', 6, Uint8Array.of(unit === 'g' ? 0 : 1));
      this.checkSession(generation);
      const confirmation = await this.getUnit();
      this.checkSession(generation);
      if (confirmation.response?.kind !== 'unit' || confirmation.response.unit !== unit) {
        throw new ProtocolError('Unit readback mismatch');
      }
      this.unit = unit;
      return result;
    } catch (error) {
      if (generation === this.generation) {
        this.fail(asError(error));
      }
      throw error;
    } finally {
      if (generation === this.generation) {
        this.unitTransition = false;
      }
    }
  }
  async setSound(enabled: boolean): Promise<CommandResult> {
    if (typeof enabled !== 'boolean') {
      throw new TypeError('Expected boolean');
    }
    if (!this.model.hasScreen) {
      throw new Error('Sound control not exposed for DOT');
    }
    return this.write('setSound', 7, Uint8Array.of(enabled ? 1 : 0), 0x10);
  }
  async setName(name: string): Promise<CommandResult> {
    if (typeof name !== 'string' || !name.length || name.includes('\0')) {
      throw new TypeError('Invalid name');
    }
    const bytes = encodeText(name);
    if (bytes.length > (this.model.family === 'legacy' ? 255 : 1024)) {
      throw new RangeError('Name too long');
    }
    return this.write('setName', 0xc, bytes, 0xb, Uint8Array.from([bytes.length, ...bytes]));
  }
  /** Raw device stage; does not implement the original app's automatic brew/restore state machine. */
  async setModeStage(mode: 1 | 2 | 3, stage: number): Promise<CommandResult> {
    this.modern();
    integer(mode, 1, 3, 'mode');
    integer(stage, 0, mode === 1 ? 0 : 5, 'stage');
    if (mode === 3 && stage === 5 && this.model.id !== 'ESPRO') {
      throw new RangeError('Stage 3/5 is ESPRO-only');
    }
    return this.write('setModeStage', 8, Uint8Array.of(mode, stage));
  }
  async setBrightness(value: number): Promise<CommandResult> {
    if (!this.model.brightness) {
      throw new Error('ESPRO-only operation');
    }
    integer(value, 0, 100, 'brightness');
    return this.write('setBrightness', 0x25, Uint8Array.of(value));
  }
  async setPrecisionRaw(value: 1 | 10): Promise<CommandResult> {
    this.modern();
    if (value !== 1 && value !== 10) {
      throw new RangeError('Precision must be 1 or 10');
    }
    return this.write('setPrecisionRaw', 0x18, Uint8Array.of(value));
  }
  async setTimingStandbyRaw(value: number): Promise<CommandResult> {
    this.modern();
    integer(value, 0, 65535, 'timing standby');
    return this.write('setTimingStandbyRaw', 0x16, Uint8Array.of(value >>> 8, value & 255, 0, 0));
  }
  async setSensitivityRaw(value: number): Promise<CommandResult> {
    this.modern();
    integer(value, 1, 255, 'sensitivity');
    return this.write('setSensitivityRaw', 0x17, Uint8Array.of(5, value));
  }
  async setRatioEnabled(enabled: boolean): Promise<CommandResult> {
    this.modern();
    if (typeof enabled !== 'boolean') {
      throw new TypeError('Expected boolean');
    }
    return this.write('setRatioEnabled', 4, Uint8Array.of(enabled ? 255 : 1, 0, 0, 0, 0));
  }
  async clearPowderWeight(): Promise<CommandResult> {
    this.modern();
    return this.write('clearPowderWeight', 4, Uint8Array.of(2, 0, 0, 0, 0));
  }
  async recordPowderWeight(): Promise<CommandResult> {
    this.modern();
    return this.write('recordPowderWeight', 4, Uint8Array.of(3));
  }
  async setPowderWeight(grams: number): Promise<CommandResult> {
    this.modern();
    if (this.unit !== 'g') {
      throw new Error('Confirm gram unit before setting powder weight');
    }
    if (!Number.isFinite(grams) || grams <= 0 || grams > 214748364.7) {
      throw new RangeError('Invalid powder weight');
    }
    const payload = new Uint8Array(5);
    payload[0] = 4;
    new DataView(payload.buffer).setInt32(1, Math.trunc(grams * 10));
    return this.write('setPowderWeight', 4, payload);
  }
  /** Explicit power-off: transport confirmation only; releases this device session afterwards. */
  async powerOff(): Promise<CommandResult> {
    this.modern();
    this.requireReady();
    const generation = this.generation;
    this.ready = false;
    const result = await this.execute('powerOff', 0xb, new Uint8Array(), true);
    this.checkSession(generation);
    await this.disconnect();
    return result;
  }
}
