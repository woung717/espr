import {
  type Appointment,
  type Command,
  commands,
  type PcmMode,
  type TemperatureUnit,
  temperatureMatchesWire,
  temperatureRange,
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
  queryAttempts?: number;
  queryTimeoutMs?: number;
  retryDelayMs?: number;
}
interface CommandPolicy {
  keepLinkOnTimeout?: boolean;
  matches?: (message: Message) => boolean;
  responseTimeoutMs?: number;
  retryDelayMs?: number;
}
interface Pending {
  code: number;
  matches?: (message: Message) => boolean;
  resolve: (value: { message: Message; response: Response }) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** Serial command/response session. Stop commands retry; other mutations never replay. */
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
  private lastResponse = -Infinity;
  private readonly timeoutMs: number;
  private readonly minWriteGapMs: number;
  private readonly queryAttempts: number;
  private readonly queryTimeoutMs: number;
  private readonly retryDelayMs: number;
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
    this.minWriteGapMs = options.minWriteGapMs ?? 180;
    this.queryAttempts = options.queryAttempts ?? 1;
    this.queryTimeoutMs = options.queryTimeoutMs ?? this.timeoutMs;
    this.retryDelayMs = options.retryDelayMs ?? 100;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new RangeError('Invalid timeoutMs');
    }
    if (!Number.isFinite(this.minWriteGapMs) || this.minWriteGapMs < 20) {
      throw new RangeError('Minimum write gap must be >= 20ms');
    }
    if (!Number.isInteger(this.queryAttempts) || this.queryAttempts < 1) {
      throw new RangeError('Invalid queryAttempts');
    }
    if (!Number.isFinite(this.queryTimeoutMs) || this.queryTimeoutMs <= 0) {
      throw new RangeError('Invalid queryTimeoutMs');
    }
    if (!Number.isFinite(this.retryDelayMs) || this.retryDelayMs < 0) {
      throw new RangeError('Invalid retryDelayMs');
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
      this.lastResponse = -Infinity;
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
        if (
          pending &&
          pending.code === message.command &&
          (!pending.matches || pending.matches(message))
        ) {
          this.lastResponse = Date.now();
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
  private execute(
    command: Command,
    attempts = 1,
    policy: CommandPolicy = {},
  ): Promise<CommandResult> {
    const generation = this.generation;
    // Snapshot mutable payload before the operation is queued.
    const data = encodeFrame(command.code, command.payload);
    const result = this.tail.then(async () => {
      if (!this.connected || generation !== this.generation) {
        throw new DisconnectedError('Session ended');
      }
      while (Date.now() - Math.max(this.lastWrite, this.lastResponse) < this.minWriteGapMs) {
        await sleep(
          this.minWriteGapMs - (Date.now() - Math.max(this.lastWrite, this.lastResponse)),
        );
      }
      if (!this.connected || generation !== this.generation) {
        throw new DisconnectedError('Session ended');
      }
      let resolve!: Pending['resolve'], reject!: Pending['reject'];
      const reply = new Promise<{ message: Message; response: Response }>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      let cancel!: (error: Error) => void;
      const cancelled = new Promise<never>((_, rej) => {
        cancel = rej;
      });
      let timer = setTimeout(() => {}, 0);
      let remaining = attempts;
      const timeout =
        policy.responseTimeoutMs ??
        (policy.keepLinkOnTimeout
          ? Math.min(this.timeoutMs, this.queryTimeoutMs)
          : attempts > 1
            ? this.queryTimeoutMs
            : this.timeoutMs);
      const operation: Pending = {
        code: command.responseCode,
        matches: policy.matches,
        resolve,
        reject: (error) => {
          reject(error);
          cancel(error);
        },
        timer,
      };
      const setTimer = (action: () => void, delay: number) => {
        clearTimeout(timer);
        timer = setTimeout(action, delay);
        operation.timer = timer;
      };
      const timeoutError = () =>
        new CommandTimeoutError(
          `${command.name} timed out${policy.keepLinkOnTimeout ? '' : '; reconnect before issuing further commands'}`,
        );
      let written: Promise<void> = Promise.resolve();
      let writeCompleted = false;
      // Keep the pending response installed while resending. A late notification from
      // an earlier attempt still resolves the command instead of falling into a gap.
      const resend = () => {
        remaining -= 1;
        if (remaining > 0 && generation === this.generation && this.connected) {
          setTimer(
            send,
            Math.max(
              policy.retryDelayMs ?? this.retryDelayMs,
              this.minWriteGapMs - (Date.now() - Math.max(this.lastWrite, this.lastResponse)),
            ),
          );
        } else if (policy.keepLinkOnTimeout && writeCompleted) {
          operation.reject(timeoutError());
        } else {
          this.fail(timeoutError());
        }
      };
      const send = () => {
        if (!this.connected || generation !== this.generation) {
          reject(new DisconnectedError('Session ended'));
          return;
        }
        this.lastWrite = Date.now();
        this.emit({ type: 'tx', command: command.name, data: data.slice() });
        // Observe every write immediately. A disconnect can reject reply while a write is pending.
        written = Promise.resolve()
          .then(() => {
            if (!this.connected || generation !== this.generation) {
              throw new DisconnectedError('Session ended');
            }
            return this.transport.write(data);
          })
          .then(() => {
            writeCompleted = true;
          })
          .catch((error) => {
            if (generation === this.generation) {
              this.fail(error instanceof Error ? error : new Error(String(error)));
            }
            reject(error);
          });
        setTimer(resend, timeout);
      };
      this.pending = operation;
      // Install before write: a notification can precede the native write promise resolution.
      send();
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
    return this.execute(commands.deviceInfo(), this.queryAttempts);
  }
  getDeviceState(): Promise<CommandResult> {
    return this.execute(commands.deviceState(), this.queryAttempts);
  }
  getAppointment(): Promise<CommandResult> {
    return this.execute(commands.appointment(this.model.family), this.queryAttempts);
  }
  getTodayCups(): Promise<CommandResult> {
    return this.execute(commands.todayCups(this.model.family), this.queryAttempts);
  }
  getHistory(): Promise<CommandResult> {
    return this.execute(commands.history(), this.queryAttempts);
  }
  clearHistory(): Promise<CommandResult> {
    return this.execute(commands.history(true));
  }
  getTemperatureSettings(): Promise<CommandResult> {
    return this.execute(commands.temperatureSettings(), this.queryAttempts);
  }
  getWorkParameters(): Promise<CommandResult> {
    return this.execute(commands.workParameters(), this.queryAttempts);
  }
  async resetSettings(): Promise<CommandResult> {
    const result = await this.execute(commands.reset());
    this.workSettings = undefined;
    this.tempSettings = undefined;
    return result;
  }
  syncTime(date = new Date(), zone: 'local' | 'utc' = 'local'): Promise<CommandResult> {
    return this.execute(commands.setTime(date, zone), this.queryAttempts);
  }
  setAppointment(value: Appointment): Promise<CommandResult> {
    return this.execute(commands.setAppointment(this.model.family, value));
  }
  setWork(enabled: boolean, mode?: PcmMode): Promise<CommandResult> {
    if (enabled) {
      return this.execute(commands.work(this.model.family, true, mode));
    }
    // Stop is idempotent: retry the mutation twice when the 180 ms receipt window elapses.
    return this.execute(commands.work(this.model.family, false, mode), 3, {
      keepLinkOnTimeout: true,
      responseTimeoutMs: 180,
      retryDelayMs: 0,
    });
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
    const range = temperatureRange(bounds.minWire, bounds.maxWire, unit);
    if (value < range.min || value > range.max) {
      throw new RangeError(
        `Temperature must be ${range.min}..${range.max} ${unit === 'celsius' ? 'Celsius' : 'Fahrenheit'}`,
      );
    }
    try {
      return await this.execute(commands.temperature(this.model.family, wire), 1, {
        keepLinkOnTimeout: true,
        matches: (message) =>
          message.payload.length > 0 && temperatureMatchesWire(message.payload[0], value, unit),
      });
    } catch (error) {
      if (
        !(error instanceof CommandTimeoutError) ||
        !this.connected ||
        generation !== this.generation
      ) {
        throw error;
      }
      // A lost setter receipt does not prove the GATT link is dead. Verify by a
      // distinct read command, without replaying the temperature mutation.
      const result = await this.getTemperatureSettings();
      if (
        result.response.kind === 'temperatureSettings' &&
        temperatureMatchesWire(result.response.presetWire, value, unit)
      ) {
        return { ...result, command: 'setTemperature' };
      }
      throw error;
    }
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
  async initialize(
    options: {
      syncClock?: boolean;
      detectModel?: boolean;
      onIdentified?: () => void | Promise<void>;
    } = {},
  ): Promise<void> {
    const generation = this.generation;
    const ensureSession = () => {
      if (!this.connected || generation !== this.generation) {
        throw new DisconnectedError('Session ended');
      }
    };
    // The original PCM flow spaces every query by 40ms. A query written immediately
    // after a response can be ignored.
    const pause = async () => {
      await sleep(40);
      ensureSession();
    };
    const info = await this.getDeviceInfo();
    await pause();
    if (options.detectModel || options.onIdentified) {
      if (info.response.kind !== 'deviceInfo' || !info.response.model) {
        const error = new ProtocolError('Unrecognized PCM project', 'modelMismatch');
        this.fail(error);
        throw error;
      }
      if (options.detectModel) {
        this.modelProfile = profile(info.response.model);
      }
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
    await options.onIdentified?.();
    ensureSession();
    if (options.syncClock) {
      await this.syncTime();
      await pause();
    }
    await this.getTemperatureSettings();
    await pause();
    await this.getWorkParameters();
    await pause();
    await this.getDeviceState();
    await pause();
    await this.getAppointment();
    await pause();
    await this.getTodayCups();
    await pause();
  }
}
