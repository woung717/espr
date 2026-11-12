import {
  type Appointment,
  type Command,
  commands,
  type PcmMode,
  type TemperatureUnit,
  temperatureToWire,
  type WorkParameters,
} from './commands';
import { type ModelId, type ModelProfile, profile } from './models';
import {
  encodeFrame,
  type Frame,
  FrameDecoder,
  type Message,
  MessageAssembler,
  ProtocolError,
} from './protocol';
import {
  parseResponse,
  type Response,
  type Status,
  type TemperatureSettings,
  type WorkParameterSettings,
} from './responses';
import type { BleTransport, Unsubscribe } from './transport';
export class DisconnectedError extends Error {
  override name = 'DisconnectedError';
}
export class CommandTimeoutError extends Error {
  override name = 'CommandTimeoutError';
}
export interface CommandResult {
  command: string;
  message: Message;
  response: Response;
}
export type DriverEvent =
  | { type: 'connection'; connected: boolean }
  | { type: 'frame'; frame: Frame }
  | { type: 'response'; message: Message; response: Response }
  | { type: 'error'; error: Error }
  | { type: 'tx'; command: string; data: Uint8Array };
export interface DriverOptions {
  timeoutMs?: number;
  minWriteGapMs?: number;
}
interface Pending {
  code: number;
  resolve: (value: { message: Message; response: Response }) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** Serial command/response session. No automatic replay of mutations. Reconnect after timeout. */
export class HappyGoDriver {
  private modelProfile: ModelProfile;
  get model(): ModelProfile {
    return this.modelProfile;
  }
  private listeners = new Set<(event: DriverEvent) => void>();
  private decoder: FrameDecoder;
  private assembler = new MessageAssembler();
  private unsubscribe?: Unsubscribe;
  private connected = false;
  private opening = false;
  private generation = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private pending?: Pending;
  private lastWrite = -Infinity;
  private readonly timeoutMs: number;
  private readonly minWriteGapMs: number;
  private workSettings?: WorkParameterSettings;
  private tempSettings?: TemperatureSettings;
  private latestStatus?: Status;
  constructor(
    readonly transport: BleTransport,
    model: ModelId,
    options: DriverOptions = {},
  ) {
    this.modelProfile = profile(model);
    this.timeoutMs = options.timeoutMs ?? 5000;
    this.minWriteGapMs = options.minWriteGapMs ?? 20;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new RangeError('Invalid timeoutMs');
    }
    if (!Number.isFinite(this.minWriteGapMs) || this.minWriteGapMs < 20) {
      throw new RangeError('Minimum write gap must be >= 20ms');
    }
    this.decoder = new FrameDecoder((error) => {
      this.assembler.reset();
      this.emit({ type: 'error', error });
    });
  }
  onEvent(listener: (event: DriverEvent) => void): Unsubscribe {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private emit(event: DriverEvent): void {
    // A screen listener must not break notification parsing or the command queue.
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        /* Consumer owns callback errors. */
      }
    }
  }
  get isConnected(): boolean {
    return this.connected;
  }
  get status(): Status | undefined {
    return this.latestStatus;
  }
  async connect(): Promise<void> {
    if (this.opening) {
      throw new Error('Connection already in progress');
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
      this.assembler.reset();
      this.lastWrite = -Infinity;
      this.workSettings = undefined;
      this.tempSettings = undefined;
      this.latestStatus = undefined;
      this.connected = true;
      this.unsubscribe = this.transport.subscribe(
        (data) => {
          if (generation === this.generation) {
            this.receive(data);
          }
        },
        (error) => {
          if (generation === this.generation) {
            this.fail(error);
          }
        },
      );
      if (!this.connected) {
        throw new DisconnectedError('Notification setup failed');
      }
      this.emit({ type: 'connection', connected: true });
    } catch (error) {
      this.invalidate(error instanceof Error ? error : new Error(String(error)));
      await this.transport.close().catch(() => {});
      throw error;
    } finally {
      this.opening = false;
    }
  }
  private invalidate(error: Error): void {
    ++this.generation;
    this.connected = false;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.decoder.reset();
    this.assembler.reset();
    this.workSettings = undefined;
    this.tempSettings = undefined;
    this.latestStatus = undefined;
    const pending = this.pending;
    this.pending = undefined;
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.emit({ type: 'connection', connected: false });
  }
  private fail(error: Error): void {
    // Reserve close before emitting events: a listener may immediately request reconnect.
    this.closing = this.closing
      .catch(() => {})
      .then(() => this.transport.close())
      .catch(() => {});
    this.invalidate(error);
    this.emit({ type: 'error', error });
  }
  private closing: Promise<void> = Promise.resolve();
  async disconnect(): Promise<void> {
    const close = this.closing.catch(() => {}).then(() => this.transport.close());
    this.closing = close.catch(() => {});
    this.invalidate(new DisconnectedError('Disconnected'));
    await close;
  }
  private receive(data: Uint8Array): void {
    const generation = this.generation;
    for (const frame of this.decoder.push(data)) {
      if (!this.connected || generation !== this.generation) {
        return;
      }
      try {
        const message = this.assembler.push(frame);
        this.emit({ type: 'frame', frame });
        if (!this.connected || generation !== this.generation) {
          return;
        }
        if (!message) {
          continue;
        }
        const response = parseResponse(this.model.family, message);
        if (response.kind === 'status') {
          this.latestStatus = response;
        }
        if (response.kind === 'temperatureSettings') {
          this.tempSettings = response;
        }
        if (response.kind === 'workParameters') {
          this.workSettings = response;
        }
        // Resolve the matching full response, never an intermediate protocol fragment.
        const pending = this.pending;
        if (pending && pending.code === message.command) {
          pending.resolve({ message, response });
        }
        this.emit({ type: 'response', message, response });
      } catch (error) {
        this.emit({
          type: 'error',
          error: error instanceof Error ? error : new ProtocolError(String(error)),
        });
      }
    }
  }
  private execute(command: Command): Promise<CommandResult> {
    const generation = this.generation;
    // Snapshot mutable payload before the operation is queued.
    const data = encodeFrame(command.code, command.payload);
    const result = this.tail.then(async () => {
      if (!this.connected || generation !== this.generation) {
        throw new DisconnectedError('Session ended');
      }
      while (Date.now() - this.lastWrite < this.minWriteGapMs) {
        await sleep(this.minWriteGapMs - (Date.now() - this.lastWrite));
      }
      if (!this.connected || generation !== this.generation) {
        throw new DisconnectedError('Session ended');
      }
      let resolve!: Pending['resolve'], reject!: Pending['reject'];
      const reply = new Promise<{ message: Message; response: Response }>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      // Install before write: a notification can precede the native write promise resolution.
      const timer = setTimeout(
        () =>
          this.fail(
            new CommandTimeoutError(
              `${command.name} timed out; reconnect before issuing further commands`,
            ),
          ),
        this.timeoutMs,
      );
      let cancel!: (error: Error) => void;
      const cancelled = new Promise<never>((_, rej) => {
        cancel = rej;
      });
      const operation: Pending = {
        code: command.responseCode,
        resolve,
        reject: (error) => {
          reject(error);
          cancel(error);
        },
        timer,
      };
      this.pending = operation;
      this.lastWrite = Date.now();
      this.emit({ type: 'tx', command: command.name, data: data.slice() });
      // Observe both promises immediately. A disconnect can reject reply while native write is pending.
      const written = Promise.resolve()
        .then(() => {
          if (!this.connected || generation !== this.generation) {
            throw new DisconnectedError('Session ended');
          }
          return this.transport.write(data);
        })
        .catch((error) => {
          if (generation === this.generation) {
            this.fail(error instanceof Error ? error : new Error(String(error)));
          }
          throw error;
        });
      try {
        const [, value] = await Promise.race([Promise.all([written, reply]), cancelled]);
        return { command: command.name, ...value };
      } finally {
        clearTimeout(timer);
        if (this.pending === operation) {
          this.pending = undefined;
        }
      }
    });
    this.tail = result.catch(() => {});
    return result;
  }
  getDeviceInfo(): Promise<CommandResult> {
    return this.execute(commands.deviceInfo());
  }
  getDeviceState(): Promise<CommandResult> {
    return this.execute(commands.deviceState());
  }
  getAppointment(): Promise<CommandResult> {
    return this.execute(commands.appointment(this.model.family));
  }
  getTodayCups(): Promise<CommandResult> {
    return this.execute(commands.todayCups(this.model.family));
  }
  getHistory(): Promise<CommandResult> {
    return this.execute(commands.history());
  }
  clearHistory(): Promise<CommandResult> {
    return this.execute(commands.history(true));
  }
  getTemperatureSettings(): Promise<CommandResult> {
    return this.execute(commands.temperatureSettings());
  }
  getWorkParameters(): Promise<CommandResult> {
    return this.execute(commands.workParameters());
  }
  async resetSettings(): Promise<CommandResult> {
    const result = await this.execute(commands.reset());
    this.workSettings = undefined;
    this.tempSettings = undefined;
    return result;
  }
  syncTime(date = new Date(), zone: 'local' | 'utc' = 'local'): Promise<CommandResult> {
    return this.execute(commands.setTime(date, zone));
  }
  setAppointment(value: Appointment): Promise<CommandResult> {
    return this.execute(commands.setAppointment(this.model.family, value));
  }
  setWork(enabled: boolean, mode?: PcmMode): Promise<CommandResult> {
    return this.execute(commands.work(this.model.family, enabled, mode));
  }
  async setTemperature(value: number, unit: TemperatureUnit = 'celsius'): Promise<CommandResult> {
    const generation = this.generation;
    const wire = temperatureToWire(value, unit);
    if (!this.tempSettings) {
      await this.getTemperatureSettings();
    }
    if (!this.connected || generation !== this.generation) {
      throw new DisconnectedError('Session ended');
    }
    const bounds = this.tempSettings;
    if (!bounds) {
      throw new DisconnectedError('Temperature settings unavailable');
    }
    if (wire < bounds.minWire || wire > bounds.maxWire) {
      throw new RangeError(
        `Temperature must encode to ${bounds.minWire}..${bounds.maxWire} Fahrenheit`,
      );
    }
    return this.execute(commands.temperature(this.model.family, wire));
  }
  async setWorkParameters(value: WorkParameters): Promise<CommandResult> {
    const generation = this.generation;
    const snapshot = { ...value };
    if (!this.workSettings) {
      await this.getWorkParameters();
    }
    if (!this.connected || generation !== this.generation) {
      throw new DisconnectedError('Session ended');
    }
    const settings = this.workSettings;
    if (!settings) {
      throw new DisconnectedError('Work settings unavailable');
    }
    const check = (name: keyof WorkParameters, bounds: { min: number; max: number }) => {
      const v = snapshot[name];
      if (v === undefined || !Number.isInteger(v) || v < bounds.min || v > bounds.max) {
        throw new RangeError(`${name}: expected ${bounds.min}..${bounds.max} in device wire units`);
      }
    };
    check('pressure', settings.pressure);
    check('soaking', settings.soaking);
    check('standstill', settings.standstill);
    if (settings.extraction) {
      check('extraction', settings.extraction);
    }
    const result = await this.execute(commands.setWorkParameters(snapshot, settings.extended));
    // A one-byte ACK triggers a separate settings read in the original. Always read back here.
    if (!this.connected || generation !== this.generation) {
      throw new DisconnectedError('Session ended');
    }
    await this.getWorkParameters();
    return result;
  }
  /** Explicit initialization. Does not start heating, clear history, reset, or enter OTA. */
  async initialize(options: { syncClock?: boolean; detectModel?: boolean } = {}): Promise<void> {
    const generation = this.generation;
    const ensureSession = () => {
      if (!this.connected || generation !== this.generation) {
        throw new DisconnectedError('Session ended');
      }
    };
    const info = await this.getDeviceInfo();
    ensureSession();
    if (options.detectModel) {
      if (info.response.kind !== 'deviceInfo' || !info.response.model) {
        const error = new ProtocolError('Unrecognized PCM project', 'modelMismatch');
        this.fail(error);
        throw error;
      }
      this.modelProfile = profile(info.response.model);
    }
    if (
      info.response.kind === 'deviceInfo' &&
      info.response.model &&
      info.response.model !== this.model.id
    ) {
      const error = new ProtocolError(
        `Selected ${this.model.id}, device reports ${info.response.model}; create a driver with the reported model`,
        'modelMismatch',
      );
      this.fail(error);
      throw error;
    }
    if (options.syncClock) {
      await this.syncTime();
      ensureSession();
    }
    await this.getTemperatureSettings();
    ensureSession();
    await this.getWorkParameters();
    ensureSession();
    await this.getDeviceState();
    ensureSession();
    await this.getAppointment();
    ensureSession();
    await this.getTodayCups();
    ensureSession();
  }
}
