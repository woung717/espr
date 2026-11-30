import type { DriverClock } from './clock';
import type { Command } from './commands';
import type { Message } from './protocol';
import type { Response } from './responses';

export interface CommandResult {
  command: string;
  message: Message;
  response: Response;
}

export interface CommandPolicy {
  keepLinkOnTimeout?: boolean;
  matches?: (message: Message) => boolean;
  responseTimeoutMs?: number;
  retryDelayMs?: number;
}

export interface Pending {
  code: number;
  matches?: (message: Message) => boolean;
  resolve: (value: { message: Message; response: Response }) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface CommandExchangeHost {
  readonly timeoutMs: number;
  readonly queryTimeoutMs: number;
  isOpen(): boolean;
  waitForGap(): Promise<void>;
  gapDelay(retryDelay: number): number;
  beginWrite(): void;
  write(data: Uint8Array): Promise<void>;
  fail(error: Error): void;
  install(pending: Pending): void;
  clear(pending: Pending): void;
  emitTx(command: string, data: Uint8Array): void;
  disconnectedError(): Error;
  timeoutError(keepLinkOnTimeout: boolean): Error;
}

/** One queued command attempt set, owning its pending reply, timers and write lifecycle. */
export class CommandExchange {
  private readonly timeout: number;
  private timer: ReturnType<typeof setTimeout>;
  private remaining: number;
  private written: Promise<void> = Promise.resolve();
  private writeCompleted = false;
  private operation?: Pending;

  constructor(
    private readonly command: Command,
    private readonly data: Uint8Array,
    attempts: number,
    private readonly policy: CommandPolicy,
    private readonly host: CommandExchangeHost,
    private readonly clock: DriverClock,
  ) {
    this.timeout =
      policy.responseTimeoutMs ??
      (policy.keepLinkOnTimeout
        ? Math.min(host.timeoutMs, host.queryTimeoutMs)
        : attempts > 1
          ? host.queryTimeoutMs
          : host.timeoutMs);
    this.remaining = attempts;
    this.timer = this.clock.setTimeout(() => {}, 0);
  }

  async run(): Promise<CommandResult> {
    await this.host.waitForGap();
    if (!this.host.isOpen()) {
      throw this.host.disconnectedError();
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
    const operation: Pending = {
      code: this.command.responseCode,
      matches: this.policy.matches,
      resolve,
      reject: (error) => {
        reject(error);
        cancel(error);
      },
      timer: this.timer,
    };
    this.operation = operation;
    this.host.install(operation);
    // Install before write: a notification can precede the native write promise resolution.
    this.send();
    try {
      const [, value] = await Promise.race([Promise.all([this.written, reply]), cancelled]);
      return { command: this.command.name, ...value };
    } finally {
      this.clock.clearTimeout(this.timer);
      this.host.clear(operation);
    }
  }

  private setTimer(action: () => void, delay: number) {
    this.clock.clearTimeout(this.timer);
    this.timer = this.clock.setTimeout(action, delay);
    if (this.operation) {
      this.operation.timer = this.timer;
    }
  }

  // Keep the pending response installed while resending. A late notification from
  // an earlier attempt still resolves the command instead of falling into a gap.
  private resend = () => {
    this.remaining -= 1;
    if (this.remaining > 0 && this.host.isOpen()) {
      this.setTimer(this.send, this.host.gapDelay(this.policy.retryDelayMs ?? 0));
    } else if (this.policy.keepLinkOnTimeout && this.writeCompleted) {
      this.operation?.reject(this.host.timeoutError(true));
    } else {
      this.host.fail(this.host.timeoutError(false));
    }
  };

  private send = () => {
    if (!this.host.isOpen()) {
      this.operation?.reject(this.host.disconnectedError());
      return;
    }
    this.host.beginWrite();
    this.host.emitTx(this.command.name, this.data.slice());
    // Observe every write immediately. A disconnect can reject reply while a write is pending.
    this.written = Promise.resolve()
      .then(() => {
        if (!this.host.isOpen()) {
          throw this.host.disconnectedError();
        }
        return this.host.write(this.data);
      })
      .then(() => {
        this.writeCompleted = true;
      })
      .catch((error: unknown) => {
        if (this.host.isOpen()) {
          this.host.fail(error instanceof Error ? error : new Error(String(error)));
        }
        this.operation?.reject(error instanceof Error ? error : new Error(String(error)));
      });
    this.setTimer(this.resend, this.timeout);
  };
}
