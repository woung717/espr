import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type BleTransport,
  CommandTimeoutError,
  DEFAULT_MODEL,
  DisconnectedError,
  type DriverClock,
  type DriverEvent,
  type DriverOptions,
  FelicitaDriver,
  MODEL_IDS,
  type ModelId,
  ProtocolError,
  type ScaleSample,
} from '../src';

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve: () => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};
const flush = async () => {
  for (let index = 0; index < 50; index++) {
    await Promise.resolve();
  }
};
class ManualClock implements DriverClock {
  time = 0;
  timers = new Map<ReturnType<typeof setTimeout>, { at: number; fn: () => void }>();
  nextId = 1;
  now = () => this.time;
  setTimeout(handler: () => void, timeout: number) {
    const id = this.nextId++ as unknown as ReturnType<typeof setTimeout>;
    this.timers.set(id, { at: this.time + Math.max(0, timeout), fn: handler });
    return id;
  }
  clearTimeout(handle: ReturnType<typeof setTimeout>) {
    this.timers.delete(handle);
  }
  setInterval(): ReturnType<typeof setInterval> {
    throw new Error('ManualClock intervals are not supported');
  }
  clearInterval(): void {}
  sleep(timeout: number) {
    return new Promise<void>((resolve) => {
      this.setTimeout(resolve, timeout);
    });
  }
  async advance(ms: number) {
    const end = this.time + Math.max(0, ms);
    for (;;) {
      await flush();
      let nextId: ReturnType<typeof setTimeout> | undefined;
      let next: { at: number; fn: () => void } | undefined;
      for (const [id, timer] of this.timers) {
        if (timer.at <= end && (!next || timer.at < next.at)) {
          nextId = id;
          next = timer;
        }
      }
      if (!next) {
        break;
      }
      this.timers.delete(nextId);
      this.time = next.at;
      next.fn();
    }
    this.time = end;
    await flush();
  }
}
function frame(options: {
  sign?: string;
  digits?: string;
  unit?: string;
  battery?: number;
}): Uint8Array {
  const sign = (options.sign ?? '+').charCodeAt(0);
  const digits = options.digits ?? '000000';
  assert.equal(digits.length, 6);
  const unit = options.unit ?? ' g';
  assert.equal(unit.length, 2);
  return Uint8Array.from([
    1,
    2,
    sign,
    ...Array.from(digits, (char) => char.charCodeAt(0)),
    unit.charCodeAt(0),
    unit.charCodeAt(1),
    0x53,
    0x4f,
    0x30,
    0x22,
    options.battery ?? 137,
    13,
    10,
  ]);
}
class FakeTransport implements BleTransport {
  model?: ModelId;
  writes: Uint8Array[] = [];
  writtenAt: number[] = [];
  openCount = 0;
  closeCount = 0;
  unsubscribeCount = 0;
  data: (data: Uint8Array) => void = () => {};
  error: (error: Error) => void = () => {};
  onWrite?: (data: Uint8Array) => void | Promise<void>;
  clock?: { now(): number };
  async open() {
    this.openCount++;
  }
  async close() {
    this.closeCount++;
  }
  subscribe(onData: (data: Uint8Array) => void, onError: (error: Error) => void) {
    this.data = onData;
    this.error = onError;
    return () => {
      this.unsubscribeCount++;
    };
  }
  async write(data: Uint8Array) {
    this.writes.push(data.slice());
    this.writtenAt.push(this.clock?.now() ?? 0);
    if (this.onWrite) {
      return this.onWrite(data);
    }
  }
}
async function ready(options: DriverOptions = {}) {
  const clock = new ManualClock();
  const transport = new FakeTransport();
  transport.clock = clock;
  const driver = new FelicitaDriver(transport, {
    timeoutMs: 100,
    minWriteGapMs: 0,
    clock,
    ...options,
  });
  await driver.connect();
  const initialization = driver.initialize();
  transport.data(frame({ digits: '000000' }));
  await initialization;
  transport.writes = [];
  transport.writtenAt = [];
  return { driver, transport, clock };
}
const commandMethods = [
  ['tare', 0x54, 'tare'],
  ['startTimer', 0x52, 'startTimer'],
  ['pauseTimer', 0x53, 'pauseTimer'],
  ['resetTimer', 0x43, 'resetTimer'],
  ['toggleTimer', 0x42, 'toggleTimer'],
  ['togglePrecision', 0x44, 'togglePrecision'],
  ['toggleUnit', 0x55, 'toggleUnit'],
  ['setWeightTimerMode', 0x32, 'setWeightTimerMode'],
] as const;

test('initialize waits for first valid frame, calls onIdentified early and gates controls', async () => {
  const clock = new ManualClock();
  const transport = new FakeTransport();
  const driver = new FelicitaDriver(transport, {
    timeoutMs: 100,
    minWriteGapMs: 0,
    clock,
  });
  const events: DriverEvent[] = [];
  driver.onEvent((event) => events.push(event));
  await driver.connect();
  assert.equal(transport.openCount, 1);
  assert.equal(driver.isConnected, true);
  assert.equal(driver.isReady, false);
  assert.deepEqual(events, [{ type: 'connection', connected: true }]);
  let identified = 0;
  const initialization = driver.initialize({
    onIdentified: () => {
      identified++;
      assert.equal(driver.isReady, false);
    },
  });
  await turn();
  assert.equal(identified, 0);
  assert.equal(driver.isReady, false);
  await assert.rejects(driver.tare(), /initialize/);
  assert.equal(transport.writes.length, 0);
  transport.data(frame({ digits: '001250', battery: 137 }));
  await initialization;
  assert.equal(identified, 1);
  assert.equal(driver.isReady, true);
  assert.equal(driver.sample?.weightGrams, 12.5);
  assert.equal(driver.sample?.flowGramsPerSecond, null);
  assert.equal(driver.sample?.measurement.timerSeconds, null);
  const types = events.map((event) => event.type);
  assert.deepEqual(types, ['connection', 'measurement', 'response', 'ready']);
  assert.equal(transport.writes.length, 0);
  await driver.disconnect();
});

test('a valid frame received between connect and initialize counts as evidence', async () => {
  const clock = new ManualClock();
  const transport = new FakeTransport();
  const driver = new FelicitaDriver(transport, {
    timeoutMs: 100,
    minWriteGapMs: 0,
    clock,
  });
  const events: DriverEvent[] = [];
  driver.onEvent((event) => events.push(event));
  await driver.connect();
  transport.data(frame({ digits: '000500' }));
  assert.equal(driver.isReady, false);
  assert.equal(driver.sample?.weightGrams, 5);
  assert.ok(events.some((event) => event.type === 'measurement'));
  let identified = 0;
  await driver.initialize({
    onIdentified: () => {
      identified++;
    },
  });
  assert.equal(identified, 1);
  assert.equal(driver.isReady, true);
  assert.equal(clock.timers.size, 0);
  await driver.disconnect();
});

test('malformed frames never count as evidence and malformed-only initialization times out', async () => {
  const clock = new ManualClock();
  const transport = new FakeTransport();
  const driver = new FelicitaDriver(transport, {
    timeoutMs: 100,
    minWriteGapMs: 0,
    clock,
  });
  const errors: Error[] = [];
  const events: DriverEvent[] = [];
  driver.onEvent((event) => {
    events.push(event);
    if (event.type === 'error') {
      errors.push(event.error);
    }
  });
  await driver.connect();
  const initialization = driver.initialize();
  const badHeader = frame({});
  badHeader[0] = 0;
  const badUnit = frame({});
  badUnit[9] = 0x6b;
  const badDigits = frame({});
  badDigits[3] = 0x2f;
  transport.data(new Uint8Array(17));
  transport.data(badHeader);
  transport.data(badDigits);
  transport.data(badUnit);
  assert.equal(errors.length, 4);
  assert.ok(errors.every((error) => error instanceof ProtocolError));
  assert.equal(driver.isReady, false);
  let settled = false;
  initialization.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await clock.advance(99);
  assert.equal(settled, false);
  const timeout = assert.rejects(
    initialization,
    (error: unknown) => error instanceof CommandTimeoutError,
  );
  await clock.advance(1);
  await timeout;
  assert.equal(driver.isConnected, false);
  assert.equal(driver.isReady, false);
  assert.ok(errors.some((error) => error instanceof CommandTimeoutError));
  assert.ok(events.some((event) => event.type === 'ready' && event.ready === false));
  assert.ok(events.some((event) => event.type === 'connection' && event.connected === false));
  await flush();
  assert.equal(transport.closeCount, 1);
  assert.equal(transport.unsubscribeCount, 1);
});

test('initialize requires a connected session, awaits onIdentified and fails on callback error', async () => {
  const unconnected = new FelicitaDriver(new FakeTransport());
  await assert.rejects(
    unconnected.initialize(),
    (error: unknown) => error instanceof DisconnectedError,
  );
  const transport = new FakeTransport();
  const driver = new FelicitaDriver(transport, { timeoutMs: 100, minWriteGapMs: 0 });
  await driver.connect();
  const gate = deferred();
  const identified = deferred();
  const initialization = driver.initialize({
    onIdentified: () => {
      identified.resolve();
      return gate.promise;
    },
  });
  transport.data(frame({ digits: '000100' }));
  await identified.promise;
  assert.equal(driver.isReady, false);
  transport.data(frame({ digits: '000200' }));
  assert.equal(driver.sample?.weightGrams, 2);
  assert.equal(driver.isReady, false);
  gate.resolve();
  await initialization;
  assert.equal(driver.isReady, true);
  await driver.disconnect();
  const failingTransport = new FakeTransport();
  const failing = new FelicitaDriver(failingTransport, { timeoutMs: 100, minWriteGapMs: 0 });
  await failing.connect();
  const failed = failing.initialize({
    onIdentified: () => {
      throw new Error('identity callback failed');
    },
  });
  failingTransport.data(frame({}));
  await assert.rejects(failed, /identity callback failed/);
  assert.equal(failing.isConnected, false);
  assert.equal(failing.isReady, false);
  await flush();
  assert.equal(failingTransport.closeCount, 1);
});

test('disconnect during waiting initialization rejects and closes the transport', async () => {
  const transport = new FakeTransport();
  const driver = new FelicitaDriver(transport, { timeoutMs: 100, minWriteGapMs: 0 });
  await driver.connect();
  const initialization = driver.initialize();
  await flush();
  const rejected = assert.rejects(
    initialization,
    (error: unknown) => error instanceof DisconnectedError,
  );
  await driver.disconnect();
  await rejected;
  assert.equal(driver.isConnected, false);
  assert.equal(driver.isReady, false);
  assert.equal(transport.closeCount, 1);
  assert.equal(transport.unsubscribeCount, 1);
});

test('valid measurements emit before ready while mutations stay gated', async () => {
  const transport = new FakeTransport();
  const driver = new FelicitaDriver(transport, { timeoutMs: 100, minWriteGapMs: 0 });
  await driver.connect();
  transport.data(frame({ digits: '000750' }));
  assert.equal(driver.isConnected, true);
  assert.equal(driver.isReady, false);
  assert.equal(driver.sample?.weightGrams, 7.5);
  for (const [method] of commandMethods) {
    const call = driver[method] as () => Promise<unknown>;
    await assert.rejects(call.call(driver), /initialize/);
  }
  assert.equal(transport.writes.length, 0);
  await driver.initialize();
  assert.equal(driver.isReady, true);
  assert.equal((await driver.tare()).confirmation, 'transport');
  await driver.disconnect();
});

test('all mutation methods write exact single ASCII bytes with transport confirmation', async () => {
  const { driver, transport } = await ready();
  for (const [method, byte, name] of commandMethods) {
    const result = await driver[method]();
    assert.deepEqual(result, { command: name, confirmation: 'transport' });
    assert.deepEqual([...(transport.writes.at(-1) ?? [])], [byte]);
  }
  assert.deepEqual(
    transport.writes.map((write) => [...write]),
    commandMethods.map(([, byte]) => [byte]),
  );
  assert.equal(transport.writes.length, 8);
  // setWeightTimerMode is never sent automatically; only these explicit calls were written.
  for (const [method] of commandMethods) {
    const call = driver[method] as unknown as (arg: unknown) => Promise<unknown>;
    await assert.rejects(call.call(driver, 'unexpected'), /takes no arguments/);
  }
  assert.equal(transport.writes.length, 8);
  await driver.disconnect();
});

test('native write completion is required and write failures invalidate without retries', async () => {
  const { driver, transport } = await ready();
  const gate = deferred();
  let completed = false;
  transport.onWrite = () => {
    if (transport.writes.length === 1) {
      return gate.promise;
    }
    // Ensure normal writes resolve immediately in this test.
    return undefined;
  };
  const first = driver.tare().then((result) => {
    completed = true;
    return result;
  });
  const second = driver.startTimer();
  await turn();
  assert.equal(transport.writes.length, 1);
  assert.equal(completed, false);
  gate.resolve();
  await Promise.all([first, second]);
  assert.equal(completed, true);
  assert.deepEqual(
    transport.writes.map((write) => [...write]),
    [[0x54], [0x52]],
  );
  assert.equal(completed, true);
  const failingTransport = new FakeTransport();
  const failing = new FelicitaDriver(failingTransport, { timeoutMs: 100, minWriteGapMs: 0 });
  await failing.connect();
  const initializing = failing.initialize();
  failingTransport.data(frame({}));
  await initializing;
  const events: DriverEvent[] = [];
  failing.onEvent((event) => events.push(event));
  failingTransport.onWrite = () => {
    throw new Error('native failed');
  };
  await assert.rejects(failing.tare(), /native failed/);
  assert.equal(failingTransport.writes.length, 1);
  assert.equal(failing.isConnected, false);
  assert.equal(failing.isReady, false);
  assert.ok(
    events.some(
      (event) =>
        event.type === 'error' &&
        event.error instanceof Error &&
        event.error.message.includes('native failed'),
    ),
  );
  await flush();
  assert.equal(failingTransport.closeCount, 1);
});

test('timeouts invalidate active and queued commands without mutation replay', async () => {
  const { driver, transport, clock } = await ready({ timeoutMs: 50 });
  transport.onWrite = () => new Promise(() => {});
  const pending = Promise.allSettled([driver.tare(), driver.startTimer(), driver.resetTimer()]);
  await flush();
  assert.equal(transport.writes.length, 1);
  await clock.advance(49);
  assert.equal(driver.isConnected, true);
  await clock.advance(1);
  const results = await pending;
  assert.deepEqual(
    results.map((result) => result.status),
    ['rejected', 'rejected', 'rejected'],
  );
  const first = results[0];
  assert.equal(first.status, 'rejected');
  if (first.status === 'rejected') {
    assert.ok(first.reason instanceof CommandTimeoutError);
  }
  for (const result of results.slice(1)) {
    if (result.status === 'rejected') {
      assert.ok(result.reason instanceof DisconnectedError);
    }
  }
  assert.equal(transport.writes.length, 1);
  assert.equal(driver.isConnected, false);
  assert.equal(driver.isReady, false);
  await flush();
  assert.equal(transport.closeCount, 1);
});

test('disconnect rejects pending writes and prevents later native completion from succeeding', async () => {
  const { driver, transport } = await ready();
  const gate = deferred();
  transport.onWrite = () => gate.promise;
  let settled = false;
  const command = driver.tare().then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await flush();
  const rejected = assert.rejects(
    driver.tare.call(driver),
    (error: unknown) => error instanceof DisconnectedError,
  );
  await driver.disconnect();
  gate.resolve();
  await command;
  await rejected;
  assert.equal(settled, true);
  assert.equal(transport.writes.length, 1);
  assert.equal(driver.isConnected, false);
  assert.equal(transport.closeCount, 1);
});

test('FIFO queue pacing defaults to 100ms and honors configured gaps including 0 and 80ms', async () => {
  const clock = new ManualClock();
  const transport = new FakeTransport();
  transport.clock = clock;
  const driver = new FelicitaDriver(transport, { timeoutMs: 5000, clock });
  await driver.connect();
  const initialization = driver.initialize();
  transport.data(frame({}));
  await initialization;
  transport.writes = [];
  transport.writtenAt = [];
  const first = driver.tare();
  const second = driver.startTimer();
  const third = driver.resetTimer();
  await flush();
  assert.deepEqual(
    transport.writes.map((write) => [...write]),
    [[0x54]],
  );
  await clock.advance(99);
  assert.equal(transport.writes.length, 1);
  await clock.advance(1);
  assert.equal(transport.writes.length, 2);
  assert.deepEqual([...transport.writes[1]], [0x52]);
  await clock.advance(99);
  assert.equal(transport.writes.length, 2);
  await clock.advance(1);
  await Promise.all([first, second, third]);
  assert.deepEqual(transport.writtenAt, [0, 100, 200]);
  await driver.disconnect();

  const clock80 = new ManualClock();
  const transport80 = new FakeTransport();
  transport80.clock = clock80;
  const driver80 = new FelicitaDriver(transport80, {
    timeoutMs: 5000,
    minWriteGapMs: 80,
    clock: clock80,
  });
  await driver80.connect();
  const initialization80 = driver80.initialize();
  transport80.data(frame({}));
  await initialization80;
  transport80.writes = [];
  transport80.writtenAt = [];
  const a = driver80.tare();
  const b = driver80.startTimer();
  await flush();
  await clock80.advance(79);
  assert.equal(transport80.writes.length, 1);
  await clock80.advance(1);
  await Promise.all([a, b]);
  assert.deepEqual(transport80.writtenAt, [0, 80]);
  await driver80.disconnect();

  const {
    driver: zeroGap,
    transport: zeroTransport,
    clock: zeroClock,
  } = await ready({
    minWriteGapMs: 0,
    timeoutMs: 5000,
  });
  const p1 = zeroGap.tare();
  const p2 = zeroGap.startTimer();
  await flush();
  await Promise.all([p1, p2]);
  assert.equal(zeroTransport.writes.length, 2);
  assert.equal(zeroClock.time, 0);
  await zeroGap.disconnect();
});

test('default command timeout is 5000ms', async () => {
  const clock = new ManualClock();
  const transport = new FakeTransport();
  const driver = new FelicitaDriver(transport, { minWriteGapMs: 0, clock });
  await driver.connect();
  const initialization = driver.initialize();
  transport.data(frame({}));
  await initialization;
  transport.onWrite = () => new Promise(() => {});
  let settled = false;
  const pending = driver.tare().then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await flush();
  await clock.advance(4999);
  assert.equal(settled, false);
  await clock.advance(1);
  await pending;
  assert.equal(settled, true);
  assert.equal(driver.isConnected, false);
  await flush();
  assert.equal(transport.closeCount, 1);
});

test('tx listener disconnect prevents the native write', async () => {
  const { driver, transport } = await ready();
  driver.onEvent((event) => {
    if (event.type === 'tx') {
      void driver.disconnect();
    }
  });
  await assert.rejects(driver.tare(), (error: unknown) => error instanceof DisconnectedError);
  assert.equal(transport.writes.length, 0);
  assert.equal(driver.isConnected, false);
  await flush();
  assert.equal(transport.closeCount, 1);
});

test('late callbacks and transport failures from old generations cannot mutate a new session', async () => {
  const { driver, transport } = await ready();
  const oldData = transport.data;
  const oldError = transport.error;
  await driver.disconnect();
  assert.equal(driver.isConnected, false);
  await driver.connect();
  oldData(frame({ digits: '009999' }));
  assert.equal(driver.sample, undefined);
  assert.equal(driver.isReady, false);
  const initialization = driver.initialize();
  transport.data(frame({ digits: '001111' }));
  await initialization;
  const initialSample = driver.sample as ScaleSample;
  assert.equal(initialSample.weightGrams, 11.11);
  assert.equal(initialSample.generation, 3);
  oldData(frame({ digits: '002222' }));
  assert.equal(driver.sample?.weightGrams, 11.11);
  oldError(new Error('stale transport failure'));
  assert.equal(driver.isConnected, true);
  assert.equal(driver.isReady, true);
  transport.error(new Error('new transport failure'));
  assert.equal(driver.isConnected, false);
  assert.equal(driver.isReady, false);
  await flush();
  assert.equal(transport.closeCount, 2);
  assert.equal(transport.unsubscribeCount, 2);
  oldData(frame({ digits: '003333' }));
  assert.equal(driver.sample, undefined);
});

test('measurement snapshots, monotonic timestamps, unknown bytes and flow/timer nulls', async () => {
  const clock = new ManualClock();
  clock.time = 100;
  const transport = new FakeTransport();
  const driver = new FelicitaDriver(transport, {
    timeoutMs: 100,
    minWriteGapMs: 0,
    clock,
  });
  const events: DriverEvent[] = [];
  driver.onEvent((event) => events.push(event));
  await driver.connect();
  const initialization = driver.initialize();
  transport.data(frame({ digits: '001000' }));
  await initialization;
  const initial = driver.sample as ScaleSample;
  assert.equal(initial.model, 'FELICITA_ARC');
  assert.equal(initial.generation, 1);
  assert.equal(initial.receivedAtMonotonicMs, 100);
  assert.equal(initial.weightGrams, 10);
  assert.equal(initial.flowGramsPerSecond, null);
  assert.equal(initial.measurement.timerSeconds, null);
  assert.equal(initial.measurement.batteryPercent, 28);
  clock.time = 250;
  transport.data(frame({ sign: '-', digits: '000250', unit: 'oz', battery: 158 }));
  const sample = driver.sample as ScaleSample;
  assert.equal(sample.receivedAtMonotonicMs, 250);
  assert.equal(sample.weightGrams, -(0.25 * 28.349523125));
  assert.equal(sample.flowGramsPerSecond, null);
  assert.equal(sample.measurement.sign, '-');
  assert.equal(sample.measurement.unit, 'oz');
  assert.equal(sample.measurement.batteryRaw, 158);
  assert.equal(sample.measurement.batteryPercent, 100);
  assert.equal(sample.measurement.timerSeconds, null);
  assert.deepEqual([...sample.measurement.unknownBytes], [0x53, 0x4f, 0x30, 0x22]);
  const snapshot = driver.sample as ScaleSample;
  snapshot.measurement.frame[0] = 99;
  snapshot.measurement.unknownBytes[0] = 99;
  snapshot.measurement.tailBytes[0] = 99;
  snapshot.measurement.weightGrams = 999;
  const fresh = driver.sample as ScaleSample;
  assert.equal(fresh.measurement.frame[0], 1);
  assert.equal(fresh.measurement.unknownBytes[0], 0x53);
  assert.equal(fresh.measurement.tailBytes[0], 13);
  assert.equal(fresh.measurement.weightGrams, -(0.25 * 28.349523125));
  let mutated = false;
  driver.onEvent((event) => {
    if (event.type === 'measurement' && !mutated) {
      mutated = true;
      event.sample.measurement.frame[0] = 77;
      event.sample.measurement.unknownBytes[0] = 77;
    }
    if (event.type === 'response') {
      assert.equal(event.frame[0], 1);
      event.frame[0] = 66;
    }
  });
  clock.time = 300;
  transport.data(frame({ digits: '000100' }));
  const afterEvent = driver.sample as ScaleSample;
  assert.equal(afterEvent.weightGrams, 1);
  assert.equal(afterEvent.measurement.frame[0], 1);
  assert.equal(afterEvent.measurement.unknownBytes[0], 0x53);
  clock.time = 290;
  const errors: Error[] = [];
  driver.onEvent((event) => {
    if (event.type === 'error') {
      errors.push(event.error);
    }
  });
  transport.data(frame({ digits: '000200' }));
  assert.equal(errors.length, 1);
  assert.ok(errors[0] instanceof ProtocolError);
  assert.match(errors[0].message, /clock moved backwards/);
  assert.equal(driver.sample?.receivedAtMonotonicMs, 300);
  assert.equal(driver.sample?.weightGrams, 1);
  assert.equal(driver.isConnected, true);
  clock.time = 350;
  transport.data(frame({ digits: '000300' }));
  assert.equal(driver.sample?.receivedAtMonotonicMs, 350);
  assert.equal(driver.sample?.weightGrams, 3);
  const responses = events.filter(
    (event): event is Extract<DriverEvent, { type: 'response' }> => event.type === 'response',
  );
  assert.ok(responses.length >= 2);
  await driver.disconnect();
});

test('malformed frames in a ready session emit ProtocolError without invalidating', async () => {
  const { driver, transport } = await ready();
  const before = driver.sample as ScaleSample;
  const errors: Error[] = [];
  driver.onEvent((event) => {
    if (event.type === 'error') {
      errors.push(event.error);
    }
  });
  transport.data(new Uint8Array(18));
  const badSign = frame({});
  badSign[2] = 0x2a;
  transport.data(badSign);
  const badDigits = frame({});
  badDigits[8] = 0x3a;
  transport.data(badDigits);
  const badUnit = frame({});
  badUnit[10] = 0x78;
  transport.data(badUnit);
  transport.data(new Uint8Array(19));
  assert.equal(errors.length, 5);
  assert.ok(errors.every((error) => error instanceof ProtocolError));
  assert.equal(driver.isConnected, true);
  assert.equal(driver.isReady, true);
  assert.deepEqual(driver.sample, before);
  transport.data(frame({ digits: '002500' }));
  assert.equal(driver.sample?.weightGrams, 25);
  await driver.disconnect();
});

test('option validation, model mismatch and constructor overloads', async () => {
  const transport = new FakeTransport();
  assert.throws(() => new FelicitaDriver(transport, { timeoutMs: 0 }), RangeError);
  assert.throws(() => new FelicitaDriver(transport, { timeoutMs: Number.NaN }), RangeError);
  assert.throws(() => new FelicitaDriver(transport, { minWriteGapMs: -1 }), RangeError);
  assert.throws(() => new FelicitaDriver(transport, { minWriteGapMs: Number.NaN }), RangeError);
  assert.throws(() => new FelicitaDriver(transport, { now: () => Number.NaN }), TypeError);
  assert.doesNotThrow(() => new FelicitaDriver(transport, { minWriteGapMs: 0 }));
  for (const model of MODEL_IDS) {
    assert.doesNotThrow(() => new FelicitaDriver(transport, model, { minWriteGapMs: 0 }));
  }
  // @ts-expect-error runtime guard for an unknown model
  assert.throws(() => new FelicitaDriver(transport, 'OTHER'), /Unknown model/);
  const mismatch = new FakeTransport();
  mismatch.model = 'OTHER' as ModelId;
  assert.throws(() => new FelicitaDriver(mismatch), /mismatch/);
  const matched = new FakeTransport();
  matched.model = DEFAULT_MODEL;
  const driver = new FelicitaDriver(matched);
  assert.equal(driver.model.id, DEFAULT_MODEL);
});

test('all three compatible models keep requested profiles and identical protocol behavior', async () => {
  assert.equal(DEFAULT_MODEL, 'FELICITA_ARC');
  const defaultTransport = new FakeTransport();
  const defaultDriver = new FelicitaDriver(defaultTransport);
  assert.equal(defaultDriver.model.id, DEFAULT_MODEL);
  assert.equal(defaultDriver.model.evidence, 'primary-reverse-engineering');
  for (const model of MODEL_IDS) {
    const transport = new FakeTransport();
    transport.model = model;
    const matched = new FelicitaDriver(transport, model, { timeoutMs: 100, minWriteGapMs: 0 });
    assert.equal(matched.model.id, model);
    const plainTransport = new FakeTransport();
    const driver = new FelicitaDriver(plainTransport, model, {
      timeoutMs: 100,
      minWriteGapMs: 0,
    });
    assert.equal(driver.model.id, model);
    assert.equal(
      driver.model.evidence,
      model === 'FELICITA_ARC' ? 'primary-reverse-engineering' : 'community-protocol-compatible',
    );
    await driver.connect();
    const initialization = driver.initialize();
    plainTransport.data(frame({ digits: '000100' }));
    await initialization;
    assert.equal(driver.sample?.model, model);
    const tare = await driver.tare();
    const toggle = await driver.toggleUnit();
    assert.deepEqual(tare, { command: 'tare', confirmation: 'transport' });
    assert.deepEqual(toggle, { command: 'toggleUnit', confirmation: 'transport' });
    assert.deepEqual(
      plainTransport.writes.map((write) => [...write]),
      [[0x54], [0x55]],
    );
    await driver.disconnect();
  }
});
