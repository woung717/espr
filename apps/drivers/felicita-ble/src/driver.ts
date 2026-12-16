import { type DriverClock, systemClock } from './clock';
import { DEFAULT_MODEL, type ModelId, type ModelProfile, profile } from './models';
import { COMMANDS, type CommandName, encodeCommand, ProtocolError } from './protocol';
import { cloneMeasurement, decodeMeasurement, type Measurement, type Response } from './responses';
import type { BleTransport, Unsubscribe } from './transport';

export class DisconnectedError extends Error {
  override name = 'DisconnectedError';
}
export class CommandTimeoutError extends Error {
  override name = 'CommandTimeoutError';
}
export interface ScaleSample {
  model: ModelId;
  generation: number;
  receivedAtMonotonicMs: number;
  weightGrams: number;
  /** No verified flow measurement exists in Felicita notification frames. */
  flowGramsPerSecond: null;
  measurement: Measurement;
}
export interface CommandResult {
  command: string;
  /** Felicita has no protocol ACK; native write completion is the only confirmation. */
  confirmation: 'transport';
}
export type DriverEvent =
  | { type: 'connection'; connected: boolean }
  | { type: 'ready'; ready: boolean }
  | { type: 'measurement'; sample: ScaleSample }
  | { type: 'response'; frame: Uint8Array; response: Response }
  | { type: 'tx'; command: string; data: Uint8Array }
  | { type: 'error'; error: Error };
export interface DriverOptions {
  timeoutMs?: number;
  /**
   * Default 100ms (Beanconqueror configuration; issue #607 requested 80ms).
   * Configurable including 0. No automatic mutation retries.
   */
  minWriteGapMs?: number;
  /** Must return monotonic milliseconds. Defaults to clock.now(). */
  now?: () => number;
  /** Timer/sleep source for deterministic tests; defaults to the host clock. */
  clock?: DriverClock;
}
interface Pending {
  reject: (error: Error) => void;
}
interface EvidenceWaiter {
  generation: number;
  resolve: () => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}
const asError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));

/** One instance per device. Connect, initialize, then invoke user-driven commands. */
export class FelicitaDriver {
  private readonly modelProfile: ModelProfile;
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
  private pending?: Pending;
  private evidenceWaiter?: EvidenceWaiter;
  private evidence = false;
  private closing: Promise<void> = Promise.resolve();
  private tail: Promise<unknown> = Promise.resolve();
  private lastWrite = -Infinity;
  private lastSampleTime = -Infinity;
  private latest?: ScaleSample;
  private readonly timeoutMs: number;
  private readonly gapMs: number;
  private readonly clock: DriverClock;
  private readonly now: () => number;
  constructor(transport: BleTransport, model?: ModelId, options?: DriverOptions);
  constructor(transport: BleTransport, options?: DriverOptions);
  constructor(
    readonly transport: BleTransport,
    modelOrOptions: ModelId | DriverOptions = DEFAULT_MODEL,
    maybeOptions: DriverOptions = {},
  ) {
    const model = typeof modelOrOptions === 'string' ? modelOrOptions : DEFAULT_MODEL;
    const options = typeof modelOrOptions === 'string' ? maybeOptions : modelOrOptions;
    if (options === null || typeof options !== 'object') {
      throw new TypeError('Invalid driver options');
    }
    this.modelProfile = profile(model);
    if (transport.model !== undefined && transport.model !== this.modelProfile.id) {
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
  }
  get isConnected(): boolean {
    return this.connected;
  }
  get isReady(): boolean {
    return this.ready;
  }
  get sample(): ScaleSample | undefined {
    return this.latest
      ? { ...this.latest, measurement: cloneMeasurement(this.latest.measurement) }
      : undefined;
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
        /* Consumer owns callback errors. */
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
      throw new Error('Call initialize() and receive the first measurement first');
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
      this.lastWrite = -Infinity;
      this.lastSampleTime = -Infinity;
      this.evidence = false;
      this.latest = undefined;
      this.connected = true;
      this.ready = false;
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
    this.evidence = false;
    this.initializing = false;
    this.latest = undefined;
    const unsubscribe = this.unsubscribe;
    this.unsubscribe = undefined;
    try {
      unsubscribe?.();
    } catch {
      /* Close still releases native subscriptions. */
    }
    const waiter = this.evidenceWaiter;
    this.evidenceWaiter = undefined;
    if (waiter) {
      this.clock.clearTimeout(waiter.timer);
      waiter.reject(error);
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
    this.latest = {
      model: this.modelProfile.id,
      generation: this.generation,
      receivedAtMonotonicMs,
      weightGrams: measurement.weightGrams,
      flowGramsPerSecond: null,
      measurement: cloneMeasurement(measurement),
    };
    this.emit({ type: 'measurement', sample: this.sample as ScaleSample });
  }
  private receive(data: Uint8Array): void {
    const generation = this.generation;
    let measurement: Measurement;
    try {
      measurement = decodeMeasurement(data);
    } catch (error) {
      this.emit({ type: 'error', error: asError(error) });
      return;
    }
    if (!this.connected || generation !== this.generation) {
      return;
    }
    this.evidence = true;
    try {
      this.publishMeasurement(measurement);
    } catch (error) {
      this.emit({ type: 'error', error: asError(error) });
      return;
    }
    if (!this.connected || generation !== this.generation) {
      return;
    }
    const waiter = this.evidenceWaiter;
    if (waiter && waiter.generation === generation) {
      this.evidenceWaiter = undefined;
      this.clock.clearTimeout(waiter.timer);
      waiter.resolve();
    }
    if (!this.connected || generation !== this.generation) {
      return;
    }
    this.emit({
      type: 'response',
      frame: measurement.frame.slice(),
      response: cloneMeasurement(measurement),
    });
  }
  /** Serializes native writes FIFO without automatic mutation retries. */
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
      const guard: Pending = { reject: cancel };
      this.pending = guard;
      const timer = this.clock.setTimeout(() => {
        if (generation === this.generation) {
          this.fail(new CommandTimeoutError('Command timed out; reconnect required'));
        }
      }, this.timeoutMs);
      try {
        return await Promise.race([task(generation), cancelled]);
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
  private command(name: CommandName, argumentCount: number): Promise<CommandResult> {
    if (argumentCount > 0) {
      throw new TypeError(`${name} takes no arguments`);
    }
    this.requireReady();
    const code = COMMANDS[name];
    return this.enqueue(async (generation) => {
      const wait = this.gapMs - (this.now() - this.lastWrite);
      if (wait > 0) {
        await this.clock.sleep(wait);
      }
      this.checkSession(generation);
      const data = encodeCommand(code);
      this.lastWrite = this.now();
      this.emit({ type: 'tx', command: name, data: data.slice() });
      this.checkSession(generation);
      try {
        await this.transport.write(data);
      } catch (error) {
        if (generation === this.generation) {
          this.fail(asError(error));
        }
        throw error;
      }
      this.checkSession(generation);
      return { command: name, confirmation: 'transport' };
    });
  }
  async initialize(options: { onIdentified?: () => void | Promise<void> } = {}): Promise<void> {
    if (this.initializing) {
      throw new Error('Initialization in progress');
    }
    this.checkSession(this.generation);
    if (options === null || typeof options !== 'object') {
      throw new TypeError('Invalid initialization options');
    }
    if (options.onIdentified !== undefined && typeof options.onIdentified !== 'function') {
      throw new TypeError('Invalid onIdentified callback');
    }
    this.initializing = true;
    this.ready = false;
    const generation = this.generation;
    try {
      if (!this.evidence) {
        await new Promise<void>((resolve, reject) => {
          const waiter: EvidenceWaiter = {
            generation,
            resolve,
            reject,
            timer: undefined as unknown as ReturnType<typeof setTimeout>,
          };
          waiter.timer = this.clock.setTimeout(() => {
            if (this.evidenceWaiter !== waiter) {
              return;
            }
            this.evidenceWaiter = undefined;
            const error = new CommandTimeoutError(
              'Initialization timed out waiting for first measurement frame; reconnect required',
            );
            if (generation === this.generation) {
              this.fail(error);
            }
            reject(error);
          }, this.timeoutMs);
          this.evidenceWaiter = waiter;
        });
        this.checkSession(generation);
      }
      await options.onIdentified?.();
      this.checkSession(generation);
      this.ready = true;
      this.emit({ type: 'ready', ready: true });
      this.checkSession(generation);
    } catch (error) {
      if (generation === this.generation) {
        this.fail(asError(error));
      }
      throw error;
    } finally {
      if (generation === this.generation) {
        this.initializing = false;
      }
    }
  }
  async tare(...ignored: []): Promise<CommandResult> {
    return this.command('tare', ignored.length);
  }
  async startTimer(...ignored: []): Promise<CommandResult> {
    return this.command('startTimer', ignored.length);
  }
  async pauseTimer(...ignored: []): Promise<CommandResult> {
    return this.command('pauseTimer', ignored.length);
  }
  async resetTimer(...ignored: []): Promise<CommandResult> {
    return this.command('resetTimer', ignored.length);
  }
  async toggleTimer(...ignored: []): Promise<CommandResult> {
    return this.command('toggleTimer', ignored.length);
  }
  async togglePrecision(...ignored: []): Promise<CommandResult> {
    return this.command('togglePrecision', ignored.length);
  }
  async toggleUnit(...ignored: []): Promise<CommandResult> {
    return this.command('toggleUnit', ignored.length);
  }
  /** Community reverse-engineered wake state ('2'); never sent automatically. */
  async setWeightTimerMode(...ignored: []): Promise<CommandResult> {
    return this.command('setWeightTimerMode', ignored.length);
  }
}
