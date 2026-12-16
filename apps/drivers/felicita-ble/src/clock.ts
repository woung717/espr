/** Injectable time and timer source for deterministic driver tests. */
export interface DriverClock {
  now(): number;
  setTimeout(handler: () => void, timeout: number): ReturnType<typeof setTimeout>;
  clearTimeout(handle: ReturnType<typeof setTimeout>): void;
  setInterval(handler: () => void, timeout: number): ReturnType<typeof setInterval>;
  clearInterval(handle: ReturnType<typeof setInterval>): void;
  sleep(timeout: number): Promise<void>;
}

export const systemClock: DriverClock = {
  now: () => performance.now(),
  setTimeout: (handler, timeout) => setTimeout(handler, timeout),
  clearTimeout: (handle) => clearTimeout(handle),
  setInterval: (handler, timeout) => setInterval(handler, timeout),
  clearInterval: (handle) => clearInterval(handle),
  sleep: (timeout) => new Promise((resolve) => setTimeout(resolve, timeout)),
};
