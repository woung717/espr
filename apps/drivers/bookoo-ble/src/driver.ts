import { type DriverClock, systemClock } from './clock';
import { commands } from './commands';
import { type ModelId, type ModelProfile, profile, type ScaleModelId } from './models';
import { decodeFrame, FRAME_LENGTH, type Frame, ProtocolError } from './protocol';
import {
  type FirmwareVersionResponse,
  type Measurement,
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

export interface ScaleSample {
  model: ScaleModelId;
  generation: number;
  receivedAtMonotonicMs: number;
  weightGrams: number;
  flowGramsPerSecond: number;
  measurement: Measurement;
}

export interface CommandResult {
  command: string;
  /** Mutations have no protocol ACK; only the firmware query is protocol-confirmed. */
  confirmation: 'protocol' | 'transport';
  response?: Response;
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
  /** Conservative command pacing; 100 ms by default, configurable including 0. */
  minWriteGapMs?: number;
  /** Timer source for deterministic tests; defaults to the host clock. */
  clock?: DriverClock;
  /** Monotonic receive timestamp source; defaults to clock.now(). */
  now?: () => number;
}

export interface InitializeOptions {
  /** Called after verified measurement evidence and before ready becomes true. */
  onIdentified?: () => void | Promise<void>;
}

interface Pending {
  generation: number;
  expectedType?: number;
  optionalResponse?: boolean;
  resolve: (response: Response) => void;
  reject: (error: Error) => void;
}

interface EvidenceWaiter {
  generation: number;
  timer: ReturnType<typeof setTimeout>;
  resolve: () => void;
  reject: (error: Error) => void;
}

const asError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));

function cloneFrame(frame: Frame): Frame {
  return { type: frame.type, payload: frame.payload.slice(), raw: frame.raw.slice() };
}

function cloneResponse(response: Response): Response {
  switch (response.kind) {
    case 'unknown':
      return {
        kind: 'unknown',
        type: response.type,
        payload: response.payload.slice(),
        raw: response.raw.slice(),
      };
    case 'measurement':
      return { ...response };
    case 'firmwareVersion':
      return { ...response };
    case 'autoMode':
      return { ...response };
    case 'powderWeight':
      return { ...response };
  }
}

/** One instance per device. Connect then initialize before mutation commands. */
export class BookooDriver {
  private modelProfile: ModelProfile;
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
  private closing: Promise<void> = Promise.resolve();
  private tail: Promise<unknown> = Promise.resolve();
  private lastWrite = -Infinity;
  private lastSampleTime = -Infinity;
  private latest?: ScaleSample;
  private firmware?: FirmwareVersionResponse;
  private evidence = false;
  private evidenceWaiter?: EvidenceWaiter;
  private readonly timeoutMs: number;
  private readonly gapMs: number;
  private readonly clock: DriverClock;
  private readonly now: () => number;

  constructor(transport: BleTransport, options?: DriverOptions);
  constructor(transport: BleTransport, model: ModelId, options?: DriverOptions);
  constructor(
    readonly transport: BleTransport,
    modelOrOptions: ModelId | DriverOptions = 'BOOKOO_THEMIS_ULTRA',
    maybeOptions: DriverOptions = {},
  ) {
    const model: ModelId =
      typeof modelOrOptions === 'string' ? modelOrOptions : 'BOOKOO_THEMIS_ULTRA';
    const options =
      typeof modelOrOptions === 'string' ? (maybeOptions ?? {}) : (modelOrOptions ?? {});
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
  }

  get isConnected(): boolean {
    return this.connected;
  }

  get isReady(): boolean {
    return this.connected && this.ready;
  }

  get sample(): ScaleSample | undefined {
    if (!this.latest) {
      return undefined;
    }
    return { ...this.latest, measurement: { ...this.latest.measurement } };
  }

  get firmwareVersion(): FirmwareVersionResponse | undefined {
    return this.firmware ? { ...this.firmware } : undefined;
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
    if (!this.connected) {
      throw new DisconnectedError('Not connected');
    }
    if (!this.ready) {
      throw new Error('Call initialize() before issuing commands');
    }
  }

  private requireCapability(supported: boolean, operation: string, code: string): void {
    if (!supported) {
      throw new Error(`${operation} is not supported on ${this.model.id} (${code} is Ultra-only)`);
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
      this.connected = true;
      this.ready = false;
      this.latest = undefined;
      this.firmware = undefined;
      this.evidence = false;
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
    this.latest = undefined;
    this.firmware = undefined;
    this.evidence = false;
    this.lastSampleTime = -Infinity;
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
    const evidenceWaiter = this.evidenceWaiter;
    this.evidenceWaiter = undefined;
    if (evidenceWaiter) {
      this.clock.clearTimeout(evidenceWaiter.timer);
      evidenceWaiter.reject(error);
    }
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
    if (!Number.isFinite(receivedAtMonotonicMs)) {
      throw new ProtocolError('Invalid monotonic receive timestamp');
    }
    if (receivedAtMonotonicMs < this.lastSampleTime) {
      throw new ProtocolError('Measurement clock moved backwards');
    }
    this.lastSampleTime = receivedAtMonotonicMs;
    this.latest = {
      model: this.model.id,
      generation: this.generation,
      receivedAtMonotonicMs,
      weightGrams: measurement.weightGrams,
      flowGramsPerSecond: measurement.flowGramsPerSecond,
      measurement: { ...measurement },
    };
    this.emit({ type: 'measurement', sample: this.sample as ScaleSample });
  }

  private isFirmwareCandidate(data: Uint8Array): boolean {
    return data.length === FRAME_LENGTH && data[1] === 0x0c;
  }

  private recordEvidence(generation: number): void {
    this.evidence = true;
    const waiter = this.evidenceWaiter;
    if (waiter && waiter.generation === generation) {
      this.evidenceWaiter = undefined;
      this.clock.clearTimeout(waiter.timer);
      waiter.resolve();
    }
  }

  private waitForEvidence(generation: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = this.clock.setTimeout(() => {
        if (generation === this.generation) {
          this.fail(new CommandTimeoutError('Measurement evidence timed out'));
        }
      }, this.timeoutMs);
      this.evidenceWaiter = { generation, timer, resolve, reject };
    });
  }

  private receive(data: Uint8Array): void {
    const generation = this.generation;
    let frame: Frame;
    try {
      frame = decodeFrame(data);
    } catch (error) {
      const failure = asError(error);
      if (this.pending?.expectedType === 0x0c && this.isFirmwareCandidate(data)) {
        this.fail(failure);
      } else {
        this.emit({ type: 'error', error: failure });
      }
      return;
    }
    try {
      const response = parseResponse(frame, this.model.id);
      if (response.kind === 'firmwareVersion') {
        this.firmware = { ...response };
        if (!this.connected || generation !== this.generation) {
          return;
        }
        this.recordEvidence(generation);
      }
      if (response.kind === 'measurement') {
        this.publishMeasurement(response);
        if (!this.connected || generation !== this.generation) {
          return;
        }
        this.recordEvidence(generation);
      }
      const pending = this.pending;
      if (
        pending &&
        pending.generation === generation &&
        pending.expectedType !== undefined &&
        pending.expectedType === frame.type
      ) {
        pending.resolve(cloneResponse(response));
      }
      if (!this.connected || generation !== this.generation) {
        return;
      }
      this.emit({
        type: 'response',
        frame: cloneFrame(frame),
        response: cloneResponse(response),
      });
    } catch (error) {
      const failure = asError(error);
      const pending = this.pending;
      if (
        pending &&
        pending.generation === generation &&
        pending.expectedType === 0x0c &&
        frame.type === 0x0c
      ) {
        this.fail(failure);
      } else {
        this.emit({ type: 'error', error: failure });
      }
    }
  }

  /** Drop an outstanding best-effort probe so user commands never wait behind it. */
  private cancelOptionalPending(): void {
    const pending = this.pending;
    if (!pending?.optionalResponse) {
      return;
    }
    this.pending = undefined;
    pending.reject(new CommandTimeoutError('Optional query superseded'));
  }

  private async waitForGap(generation: number): Promise<void> {
    for (;;) {
      const remaining = this.gapMs - (this.clock.now() - this.lastWrite);
      if (remaining <= 0) {
        return;
      }
      await this.clock.sleep(remaining);
      this.checkSession(generation);
    }
  }

  /**
   * Serialize one command FIFO. The timeout covers native write completion and, for
   * protocol queries, the matching reply. Mutations are never replayed automatically.
   */
  private execute(
    name: string,
    data: Uint8Array,
    options: {
      protocolResponseType?: number;
      requireReady?: boolean;
      optionalResponse?: boolean;
    } = {},
  ): Promise<CommandResult> {
    if (options.requireReady !== false) {
      this.requireReady();
    } else if (!this.connected) {
      throw new DisconnectedError('Not connected');
    }
    this.cancelOptionalPending();
    const generation = this.generation;
    const result = this.tail.then(async () => {
      this.checkSession(generation);
      if (!options.optionalResponse) {
        this.cancelOptionalPending();
      }
      let cancel!: (error: Error) => void;
      const cancelled = new Promise<never>((_, reject) => {
        cancel = reject;
      });
      cancelled.catch(() => {});
      let resolveReply!: (response: Response) => void;
      let rejectReply!: (error: Error) => void;
      const reply = new Promise<Response>((resolve, reject) => {
        resolveReply = resolve;
        rejectReply = reject;
      });
      reply.catch(() => {});
      const pending: Pending = {
        generation,
        expectedType: options.protocolResponseType,
        optionalResponse: options.optionalResponse === true,
        resolve: resolveReply,
        reject: (error) => {
          rejectReply(error);
          cancel(error);
        },
      };
      this.pending = pending;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([this.waitForGap(generation), cancelled]);
        this.checkSession(generation);
        if (this.pending !== pending) {
          throw new CommandTimeoutError(`${name} superseded`);
        }
        timer = this.clock.setTimeout(() => {
          if (generation !== this.generation) {
            return;
          }
          const timeout = new CommandTimeoutError(`${name} timed out`);
          if (options.optionalResponse) {
            if (this.pending === pending) {
              this.pending = undefined;
            }
            pending.reject(timeout);
          } else {
            this.fail(timeout);
          }
        }, this.timeoutMs);
        this.lastWrite = this.clock.now();
        this.emit({ type: 'tx', command: name, data: data.slice() });
        this.checkSession(generation);
        const send = Promise.resolve()
          .then(() => {
            this.checkSession(generation);
            return this.transport.write(data.slice());
          })
          .catch((error: unknown) => {
            const failure = asError(error);
            if (generation === this.generation && !(failure instanceof DisconnectedError)) {
              this.fail(failure);
            }
            throw failure;
          });
        await Promise.race([send, cancelled]);
        this.checkSession(generation);
        if (options.protocolResponseType === undefined) {
          return { command: name, confirmation: 'transport' as const };
        }
        const response = await Promise.race([reply, cancelled]);
        this.checkSession(generation);
        return { command: name, confirmation: 'protocol' as const, response };
      } finally {
        if (timer !== undefined) {
          this.clock.clearTimeout(timer);
        }
        if (this.pending === pending) {
          this.pending = undefined;
        }
      }
    });
    this.tail = result.catch(() => {});
    return result;
  }

  private mutate(name: string, data: Uint8Array): Promise<CommandResult> {
    return this.execute(name, data);
  }

  private requestFirmwareVersion(optional: boolean): Promise<CommandResult> {
    this.requireCapability(this.model.supportsFirmwareQuery, 'getFirmwareVersion', '0x0A');
    return this.execute('getFirmwareVersion', commands.getFirmwareVersion(), {
      protocolResponseType: 0x0c,
      requireReady: false,
      optionalResponse: optional,
    });
  }

  /**
   * Sends 0x0A and waits for a matching valid 0x0C response (protocol confirmation).
   * Ultra only and firmware-gated (release V3.0.4+).
   */
  async getFirmwareVersion(): Promise<CommandResult> {
    return this.requestFirmwareVersion(false);
  }

  async initialize(options: InitializeOptions = {}): Promise<void> {
    if (this.initializing) {
      throw new Error('Initialization in progress');
    }
    this.checkSession(this.generation);
    this.initializing = true;
    this.ready = false;
    const generation = this.generation;
    try {
      if (this.model.supportsFirmwareQuery) {
        // Best-effort probe: current firmware can reply 0x0C for firmwareVersion.
        // A scale that ignores 0x0A still identifies from the 0x0B stream, and the
        // probe's timeout never invalidates the session.
        void this.requestFirmwareVersion(true).catch(() => {});
      }
      // Both models stream 0x0B measurements once notifications are enabled. Accept
      // either the first valid measurement or a valid Ultra firmware reply as evidence.
      if (!this.evidence) {
        await this.waitForEvidence(generation);
      }
      this.checkSession(generation);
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
      this.initializing = false;
    }
  }

  async tare(): Promise<CommandResult> {
    return this.mutate('tare', commands.tare());
  }

  async tareAndStartTimer(): Promise<CommandResult> {
    return this.mutate('tareAndStartTimer', commands.tareAndStartTimer());
  }

  async startTimer(): Promise<CommandResult> {
    return this.mutate('startTimer', commands.startTimer());
  }

  /** Stops/pauses the scale timer (0x05). It never stops the coffee machine. */
  async pauseTimer(): Promise<CommandResult> {
    return this.mutate('pauseTimer', commands.pauseTimer());
  }

  /** Alias for pauseTimer: the documented 0x05 command stops the timer. */
  async stopTimer(): Promise<CommandResult> {
    return this.mutate('pauseTimer', commands.pauseTimer());
  }

  async resetTimer(): Promise<CommandResult> {
    return this.mutate('resetTimer', commands.resetTimer());
  }

  async setFlowSmoothing(enabled: boolean): Promise<CommandResult> {
    return this.mutate('setFlowSmoothing', commands.setFlowSmoothing(enabled));
  }

  async setBeepLevel(level: number): Promise<CommandResult> {
    return this.mutate('setBeepLevel', commands.setBeepLevel(level, this.model.beepLevelMax));
  }

  async setAutoOffMinutes(minutes: number): Promise<CommandResult> {
    return this.mutate('setAutoOffMinutes', commands.setAutoOffMinutes(minutes));
  }

  async setPowderWeight(grams: number): Promise<CommandResult> {
    this.requireCapability(this.model.supportsPowderWeight, 'setPowderWeight', '0x0D');
    return this.mutate('setPowderWeight', commands.setPowderWeight(grams));
  }

  async resetAutoOffCountdown(): Promise<CommandResult> {
    return this.mutate('resetAutoOffCountdown', commands.resetAutoOffCountdown());
  }

  /**
   * Terminal transport-confirmed shutdown (0x15). Ultra release 4.0.0+ (not while
   * charging) or Mini public V1.4.3+ (Mini V1.4.2 used 0x11, not auto-selected). The
   * host is responsible for firmware/charging gating because Mini has no firmware query
   * and notifications do not expose charging state.
   */
  async requestShutdown(): Promise<CommandResult> {
    this.requireReady();
    const generation = this.generation;
    this.ready = false;
    const result = await this.execute('requestShutdown', commands.requestShutdown(), {
      requireReady: false,
    });
    this.checkSession(generation);
    await this.disconnect();
    return result;
  }

  async powerOff(): Promise<CommandResult> {
    return this.requestShutdown();
  }
}
