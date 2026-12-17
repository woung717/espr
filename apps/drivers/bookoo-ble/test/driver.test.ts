import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type BleTransport,
  BookooDriver,
  CommandTimeoutError,
  DisconnectedError,
  type DriverClock,
  type DriverEvent,
  type DriverOptions,
  encodeFrame,
  type ModelId,
  ProtocolError,
  systemClock,
} from '../src';

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
const flush = async () => {
  for (let i = 0; i < 50; i++) {
    await Promise.resolve();
  }
};
const deferred = () => {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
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

class FakeTransport implements BleTransport {
  model?: ModelId;
  writes: { data: Uint8Array; time: number }[] = [];
  callbacks: {
    onData: (data: Uint8Array) => void;
    onError: (error: Error) => void;
  }[] = [];
  openCount = 0;
  closeCount = 0;
  unsubscribeCount = 0;
  data?: (data: Uint8Array) => void;
  error?: (error: Error) => void;
  onWrite?: (data: Uint8Array) => void | Promise<void>;
  autoFirmware = true;
  clock: DriverClock = systemClock;

  async open() {
    this.openCount++;
  }
  async close() {
    this.closeCount++;
  }
  subscribe(onData: (data: Uint8Array) => void, onError: (error: Error) => void) {
    this.data = onData;
    this.error = onError;
    this.callbacks.push({ onData, onError });
    return () => {
      if (this.data === onData) {
        this.data = undefined;
        this.error = undefined;
      }
      this.unsubscribeCount++;
    };
  }
  async write(data: Uint8Array) {
    const copy = data.slice();
    this.writes.push({ data: copy, time: this.clock.now() });
    if (this.onWrite) {
      return this.onWrite(copy);
    }
    if (
      this.autoFirmware &&
      copy.length === 6 &&
      copy[0] === 0x03 &&
      copy[1] === 0x0a &&
      copy[2] === 0x0a
    ) {
      this.push(encodeFrame(0x0c, [0x04, 0x00]));
    }
  }
  push(data: Uint8Array) {
    this.data?.(data);
  }
}

function measurementFrame(
  options: {
    weight?: number;
    weightSign?: number;
    flow?: number;
    flowSign?: number;
    timer?: number;
    battery?: number;
  } = {},
) {
  const {
    weight = 0,
    weightSign = 0x2b,
    flow = 0,
    flowSign = 0x2b,
    timer = 0,
    battery = 50,
  } = options;
  return encodeFrame(0x0b, [
    (timer >> 16) & 0xff,
    (timer >> 8) & 0xff,
    timer & 0xff,
    1,
    weightSign,
    (weight >> 16) & 0xff,
    (weight >> 8) & 0xff,
    weight & 0xff,
    flowSign,
    (flow >> 8) & 0xff,
    flow & 0xff,
    battery,
    0,
    0,
    0,
    0,
    0,
  ]);
}

function makeDriver(
  transport = new FakeTransport(),
  clock = new ManualClock(),
  options: DriverOptions = {},
  model?: ModelId,
) {
  transport.clock = clock;
  const resolvedOptions: DriverOptions = {
    timeoutMs: 100,
    minWriteGapMs: 0,
    clock,
    ...options,
  };
  const driver =
    model === undefined
      ? new BookooDriver(transport, resolvedOptions)
      : new BookooDriver(transport, model, resolvedOptions);
  return { driver, transport, clock };
}

async function ready(
  transport = new FakeTransport(),
  clock = new ManualClock(),
  options: DriverOptions = {},
  model?: ModelId,
) {
  const context = makeDriver(transport, clock, options, model);
  await context.driver.connect();
  context.transport.push(measurementFrame({ weight: 100 }));
  await context.driver.initialize();
  await turn();
  context.transport.writes = [];
  return context;
}

test('connect, measurement initialization, identity milestone and ready gating', async () => {
  const transport = new FakeTransport();
  const clock = new ManualClock();
  transport.autoFirmware = false;
  const driver = new BookooDriver(transport, { timeoutMs: 100, minWriteGapMs: 0, clock });
  transport.clock = clock;
  const events: DriverEvent[] = [];
  driver.onEvent((event) => events.push(event));

  assert.equal(driver.isConnected, false);
  assert.equal(driver.isReady, false);
  await assert.rejects(driver.initialize(), DisconnectedError);
  await assert.rejects(driver.tare(), DisconnectedError);

  await driver.connect();
  assert.equal(driver.isConnected, true);
  assert.equal(driver.isReady, false);
  assert.ok(events.some((event) => event.type === 'connection' && event.connected));
  await assert.rejects(driver.tare(), /initialize/);
  assert.equal(transport.writes.length, 0);

  const identified = deferred();
  const gate = deferred();
  const initialization = driver.initialize({
    onIdentified: async () => {
      assert.equal(driver.isReady, false);
      // The best-effort firmware probe is sent, but its reply is not required.
      assert.ok(driver.sample);
      identified.resolve();
      await gate.promise;
      assert.equal(driver.isReady, false);
    },
  });
  transport.push(measurementFrame({ weight: 100 }));
  await identified.promise;
  assert.equal(driver.isReady, false);
  await assert.rejects(driver.initialize(), /Initialization in progress/);
  await assert.rejects(driver.tare(), /initialize/);
  gate.resolve();
  await initialization;
  await turn();
  assert.equal(driver.isReady, true);
  assert.ok(events.some((event) => event.type === 'ready' && event.ready));
  assert.equal(driver.firmwareVersion, undefined);
  assert.deepEqual(
    transport.writes.map((write) => [...write.data]),
    [[0x03, 0x0a, 0x0a, 0x00, 0x00, 0x03]],
  );

  transport.autoFirmware = true;
  transport.writes = [];
  const firmware = await driver.getFirmwareVersion();
  assert.equal(firmware.confirmation, 'protocol');
  assert.equal(firmware.command, 'getFirmwareVersion');
  assert.equal(firmware.response?.kind, 'firmwareVersion');
  assert.deepEqual(
    transport.writes.map((write) => [...write.data]),
    [[0x03, 0x0a, 0x0a, 0x00, 0x00, 0x03]],
  );
  assert.equal(driver.firmwareVersion?.versionRaw, 0x0400);
  await driver.disconnect();
});

test('Ultra initialization accepts a firmware reply when the scale supports it', async () => {
  const transport = new FakeTransport();
  const clock = new ManualClock();
  transport.clock = clock;
  const driver = new BookooDriver(transport, { timeoutMs: 100, minWriteGapMs: 0, clock });
  let identified = false;
  await driver.connect();
  await driver.initialize({
    onIdentified: () => {
      identified = true;
      assert.equal(driver.isReady, false);
    },
  });
  assert.equal(identified, true);
  assert.equal(driver.isReady, true);
  assert.equal(driver.firmwareVersion?.versionRaw, 0x0400);
  assert.equal(driver.sample, undefined);
  assert.deepEqual(
    transport.writes.map((write) => [...write.data]),
    [[0x03, 0x0a, 0x0a, 0x00, 0x00, 0x03]],
  );
  await driver.disconnect();
});

test('optional firmware probe times out silently without invalidating the link', async () => {
  const clock = new ManualClock();
  const transport = new FakeTransport();
  transport.clock = clock;
  transport.autoFirmware = false;
  const driver = new BookooDriver(transport, { timeoutMs: 100, minWriteGapMs: 0, clock });
  const events: DriverEvent[] = [];
  driver.onEvent((event) => events.push(event));
  await driver.connect();
  const initialization = driver.initialize();
  transport.push(measurementFrame({ weight: 500 }));
  await initialization;
  await turn();
  assert.equal(driver.isReady, true);
  assert.equal(transport.writes.length, 1);
  assert.equal(transport.writes[0].data[2], 0x0a);
  assert.equal(driver.firmwareVersion, undefined);

  await clock.advance(100);
  assert.equal(driver.isConnected, true);
  assert.equal(driver.isReady, true);
  assert.equal(events.filter((event) => event.type === 'error').length, 0);

  transport.writes = [];
  const tare = await driver.tare();
  assert.equal(tare.command, 'tare');
  assert.deepEqual(
    transport.writes.map((write) => write.data[2]),
    [0x01],
  );
  await driver.disconnect();
});

test('a queued command cancels a pending optional firmware probe immediately', async () => {
  const clock = new ManualClock();
  const transport = new FakeTransport();
  transport.clock = clock;
  transport.autoFirmware = false;
  const driver = new BookooDriver(transport, { timeoutMs: 100, minWriteGapMs: 0, clock });
  await driver.connect();
  const initialization = driver.initialize();
  transport.push(measurementFrame({ weight: 500 }));
  await initialization;
  await turn();
  assert.equal(transport.writes.length, 1);
  assert.equal(transport.writes[0].data[2], 0x0a);

  transport.writes = [];
  const tare = await driver.tare();
  assert.equal(tare.command, 'tare');
  assert.deepEqual(
    transport.writes.map((write) => write.data[2]),
    [0x01],
  );
  await clock.advance(100);
  assert.equal(driver.isConnected, true);
  await driver.disconnect();
});

test('early measurements publish during initialization while controls stay gated', async () => {
  const transport = new FakeTransport();
  const clock = new ManualClock();
  transport.clock = clock;
  transport.autoFirmware = false;
  const driver = new BookooDriver(transport, { timeoutMs: 100, minWriteGapMs: 0, clock });
  const events: DriverEvent[] = [];
  driver.onEvent((event) => events.push(event));
  await driver.connect();
  const initialization = driver.initialize();
  await turn();
  assert.equal(transport.writes.length, 1);
  assert.deepEqual([...transport.writes[0].data], [0x03, 0x0a, 0x0a, 0x00, 0x00, 0x03]);
  assert.equal(driver.isReady, false);
  await assert.rejects(driver.tare(), /initialize/);

  transport.push(measurementFrame({ weight: 1234, flow: 45, timer: 2500 }));
  assert.equal(driver.sample?.weightGrams, 12.34);
  assert.equal(driver.sample?.flowGramsPerSecond, 0.45);
  assert.equal(driver.sample?.measurement.timerMilliseconds, 2500);
  assert.ok(events.some((event) => event.type === 'measurement'));
  assert.equal(driver.isReady, false);

  await initialization;
  assert.equal(driver.isReady, true);
  assert.equal(driver.sample?.weightGrams, 12.34);
  await driver.disconnect();
});

test('measurement evidence timeout invalidates the session without replay', async () => {
  const clock = new ManualClock();
  const transport = new FakeTransport();
  transport.clock = clock;
  transport.autoFirmware = false;
  const driver = new BookooDriver(transport, {
    timeoutMs: 25,
    minWriteGapMs: 0,
    clock,
  });
  const events: DriverEvent[] = [];
  driver.onEvent((event) => events.push(event));
  await driver.connect();
  const timedOut = driver.initialize();
  const rejection = assert.rejects(timedOut, CommandTimeoutError);
  await clock.advance(25);
  await rejection;
  assert.equal(driver.isConnected, false);
  assert.equal(driver.isReady, false);
  assert.equal(transport.writes.length, 1);
  assert.equal(transport.writes[0].data[2], 0x0a);
  assert.ok(
    events.some((event) => event.type === 'error' && event.error instanceof CommandTimeoutError),
  );
  assert.ok(events.some((event) => event.type === 'connection' && !event.connected));
  assert.ok(transport.closeCount >= 1);
});

test('malformed notifications emit errors without corrupting measurements or killing the link', async () => {
  const { driver, transport } = await ready();
  const events: DriverEvent[] = [];
  driver.onEvent((event) => events.push(event));

  transport.push(measurementFrame({ weight: 1000, flow: 25 }));
  assert.equal(driver.sample?.weightGrams, 10);
  assert.equal(driver.sample?.flowGramsPerSecond, 0.25);
  const firstSample = driver.sample;

  transport.push(new Uint8Array(19));
  const badHeader = encodeFrame(0x0b, []);
  badHeader[0] = 0x04;
  transport.push(badHeader);
  const badChecksum = measurementFrame({ weight: 9999 });
  badChecksum[19] ^= 1;
  transport.push(badChecksum);
  transport.push(measurementFrame({ weight: 500, battery: 101 }));
  transport.push(measurementFrame({ weight: 500, weightSign: 0x00 }));

  const errors = events.filter((event) => event.type === 'error');
  assert.equal(errors.length, 5);
  assert.ok(
    errors.every((event) => event.type === 'error' && event.error instanceof ProtocolError),
  );
  assert.equal(driver.isConnected, true);
  assert.equal(driver.isReady, true);
  assert.deepEqual(driver.sample, firstSample);
  assert.equal(events.filter((event) => event.type === 'measurement').length, 1);

  transport.push(measurementFrame({ weight: 2000, flow: 50 }));
  assert.equal(driver.sample?.weightGrams, 20);
  assert.equal(driver.sample?.flowGramsPerSecond, 0.5);
  assert.equal(events.filter((event) => event.type === 'measurement').length, 2);
  await driver.disconnect();
});

test('malformed notifications do not satisfy initialization evidence', async () => {
  const transport = new FakeTransport();
  const clock = new ManualClock();
  transport.clock = clock;
  transport.autoFirmware = false;
  const driver = new BookooDriver(transport, { timeoutMs: 100, minWriteGapMs: 0, clock });
  const events: DriverEvent[] = [];
  driver.onEvent((event) => events.push(event));
  await driver.connect();
  const initialization = driver.initialize();
  await turn();
  const bad = measurementFrame({ weight: 100 });
  bad[19] ^= 1;
  transport.push(bad);
  assert.equal(driver.isConnected, true);
  assert.equal(driver.isReady, false);
  assert.ok(events.some((event) => event.type === 'error' && event.error instanceof ProtocolError));
  transport.push(measurementFrame({ weight: 1234 }));
  await initialization;
  assert.equal(driver.isReady, true);
  assert.equal(driver.sample?.weightGrams, 12.34);
  assert.equal(transport.writes.length, 1);
  assert.equal(transport.writes[0].data[2], 0x0a);
  await driver.disconnect();
});

test('measurement timestamps stay monotonic and snapshots do not leak internals', async () => {
  let time = 100;
  const { driver, transport, clock } = await ready(new FakeTransport(), new ManualClock(), {
    now: () => time,
  });
  const events: DriverEvent[] = [];
  driver.onEvent((event) => events.push(event));
  assert.equal(driver.sample?.weightGrams, 1);

  transport.push(measurementFrame({ weight: 1234, flow: 45 }));
  const sample = driver.sample;
  assert.ok(sample);
  assert.equal(sample.model, 'BOOKOO_THEMIS_ULTRA');
  assert.equal(typeof sample.generation, 'number');
  assert.equal(sample.receivedAtMonotonicMs, 100);
  assert.equal(sample.weightGrams, 12.34);
  assert.equal(sample.flowGramsPerSecond, 0.45);
  assert.equal(sample.measurement.weightRaw, 1234);
  assert.equal(sample.measurement.timerMilliseconds, 0);

  sample.weightGrams = 999;
  sample.measurement.weightGrams = 888;
  assert.equal(driver.sample?.weightGrams, 12.34);
  assert.equal(driver.sample?.measurement.weightGrams, 12.34);
  const measurementEvent = events.find((event) => event.type === 'measurement');
  assert.ok(measurementEvent && measurementEvent.type === 'measurement');
  measurementEvent.sample.measurement.weightGrams = 777;
  assert.equal(driver.sample?.measurement.weightGrams, 12.34);

  time = 99;
  transport.push(measurementFrame({ weight: 2000, flow: 50 }));
  assert.equal(driver.sample?.receivedAtMonotonicMs, 100);
  assert.equal(driver.sample?.weightGrams, 12.34);
  assert.ok(
    events.some(
      (event) =>
        event.type === 'error' &&
        event.error instanceof ProtocolError &&
        /backwards/.test(event.error.message),
    ),
  );

  time = 200;
  transport.push(measurementFrame({ weight: 2000, flow: 50 }));
  assert.equal(driver.sample?.receivedAtMonotonicMs, 200);
  assert.equal(driver.sample?.weightGrams, 20);
  await clock.advance(0);
  await driver.disconnect();
});

test('all mutation commands send exact documented bytes with transport confirmation', async () => {
  const { driver, transport } = await ready();
  const txEvents: DriverEvent[] = [];
  driver.onEvent((event) => txEvents.push(event));
  const calls: [() => Promise<unknown>, string, number[]][] = [
    [() => driver.tare(), 'tare', [0x03, 0x0a, 0x01, 0x00, 0x00, 0x08]],
    [() => driver.tareAndStartTimer(), 'tareAndStartTimer', [0x03, 0x0a, 0x07, 0x00, 0x00, 0x0e]],
    [() => driver.startTimer(), 'startTimer', [0x03, 0x0a, 0x04, 0x00, 0x00, 0x0d]],
    [() => driver.pauseTimer(), 'pauseTimer', [0x03, 0x0a, 0x05, 0x00, 0x00, 0x0c]],
    [() => driver.stopTimer(), 'pauseTimer', [0x03, 0x0a, 0x05, 0x00, 0x00, 0x0c]],
    [() => driver.resetTimer(), 'resetTimer', [0x03, 0x0a, 0x06, 0x00, 0x00, 0x0f]],
    [
      () => driver.setFlowSmoothing(false),
      'setFlowSmoothing',
      [0x03, 0x0a, 0x08, 0x00, 0x00, 0x01],
    ],
    [() => driver.setFlowSmoothing(true), 'setFlowSmoothing', [0x03, 0x0a, 0x08, 0x01, 0x00, 0x00]],
    [() => driver.setBeepLevel(0), 'setBeepLevel', [0x03, 0x0a, 0x02, 0x00, 0x00, 0x0b]],
    [() => driver.setBeepLevel(1), 'setBeepLevel', [0x03, 0x0a, 0x02, 0x00, 0x01, 0x0a]],
    [() => driver.setBeepLevel(2), 'setBeepLevel', [0x03, 0x0a, 0x02, 0x00, 0x02, 0x09]],
    [() => driver.setBeepLevel(3), 'setBeepLevel', [0x03, 0x0a, 0x02, 0x00, 0x03, 0x08]],
    [() => driver.setAutoOffMinutes(5), 'setAutoOffMinutes', [0x03, 0x0a, 0x03, 0x00, 0x05, 0x0f]],
    [() => driver.setAutoOffMinutes(30), 'setAutoOffMinutes', [0x03, 0x0a, 0x03, 0x00, 0x1e, 0x14]],
    [() => driver.setPowderWeight(0.1), 'setPowderWeight', [0x03, 0x0a, 0x0d, 0x00, 0x01, 0x05]],
    [() => driver.setPowderWeight(18.2), 'setPowderWeight', [0x03, 0x0a, 0x0d, 0x00, 0xb6, 0xb2]],
    [() => driver.setPowderWeight(999.9), 'setPowderWeight', [0x03, 0x0a, 0x0d, 0x27, 0x0f, 0x2c]],
    [
      () => driver.resetAutoOffCountdown(),
      'resetAutoOffCountdown',
      [0x03, 0x0a, 0x25, 0x00, 0x00, 0x2c],
    ],
  ];
  for (const [invoke, command, expected] of calls) {
    const result = (await invoke()) as {
      command: string;
      confirmation: string;
      response?: unknown;
    };
    assert.equal(result.command, command);
    assert.equal(result.confirmation, 'transport');
    assert.equal(result.response, undefined);
    assert.deepEqual([...transport.writes[transport.writes.length - 1].data], expected, command);
    assert.deepEqual(
      txEvents[txEvents.length - 1],
      {
        type: 'tx',
        command,
        data: Uint8Array.from(expected),
      },
      command,
    );
  }
  assert.equal(transport.writes.length, calls.length);
  await driver.disconnect();
});

test('requestShutdown is a terminal transport-confirmed write and requires ready', async () => {
  const { driver, transport } = await ready();
  const gate = deferred();
  transport.onWrite = () => gate.promise;
  const off = driver.requestShutdown();
  assert.equal(driver.isReady, false);
  await assert.rejects(driver.tare(), /initialize/);
  await turn();
  assert.equal(transport.writes.length, 1);
  assert.deepEqual([...transport.writes[0].data], [0x03, 0x0a, 0x15, 0x00, 0x00, 0x1c]);
  assert.equal(driver.isConnected, true);
  gate.resolve();
  const result = await off;
  assert.equal(result.command, 'requestShutdown');
  assert.equal(result.confirmation, 'transport');
  assert.equal(result.response, undefined);
  assert.equal(driver.isConnected, false);
  assert.equal(driver.isReady, false);
  assert.ok(transport.closeCount >= 1);

  const secondTransport = new FakeTransport();
  const secondClock = new ManualClock();
  secondTransport.clock = secondClock;
  const secondDriver = new BookooDriver(secondTransport, {
    timeoutMs: 100,
    minWriteGapMs: 0,
    clock: secondClock,
  });
  await secondDriver.connect();
  await assert.rejects(secondDriver.requestShutdown(), /initialize/);
  const secondInitialization = secondDriver.initialize();
  secondTransport.push(measurementFrame({ weight: 0 }));
  await secondInitialization;
  const poweredOff = await secondDriver.powerOff();
  assert.equal(poweredOff.confirmation, 'transport');
  assert.deepEqual(
    [...secondTransport.writes[secondTransport.writes.length - 1].data],
    [0x03, 0x0a, 0x15, 0x00, 0x00, 0x1c],
  );
  assert.equal(secondDriver.isConnected, false);
});

test('invalid arguments reject with RangeError or TypeError before any write', async () => {
  const { driver, transport } = await ready();
  transport.writes = [];
  const invalid: [() => Promise<unknown>, typeof Error][] = [
    [() => driver.setFlowSmoothing('yes' as unknown as boolean), TypeError],
    [() => driver.setBeepLevel(4), RangeError],
    [() => driver.setBeepLevel(-1), RangeError],
    [() => driver.setBeepLevel(1.5), RangeError],
    [() => driver.setBeepLevel('1' as unknown as number), TypeError],
    [() => driver.setAutoOffMinutes(4), RangeError],
    [() => driver.setAutoOffMinutes(31), RangeError],
    [() => driver.setAutoOffMinutes(5.5), RangeError],
    [() => driver.setAutoOffMinutes('5' as unknown as number), TypeError],
    [() => driver.setPowderWeight(0), RangeError],
    [() => driver.setPowderWeight(0.09), RangeError],
    [() => driver.setPowderWeight(1000), RangeError],
    [() => driver.setPowderWeight(Number.NaN), RangeError],
    [() => driver.setPowderWeight(Number.POSITIVE_INFINITY), RangeError],
    [() => driver.setPowderWeight('18.2' as unknown as number), TypeError],
  ];
  for (const [invoke, ErrorClass] of invalid) {
    await assert.rejects(invoke(), ErrorClass);
  }
  assert.equal(transport.writes.length, 0);
  await driver.disconnect();

  assert.throws(() => new BookooDriver(transport, { timeoutMs: 0 }), RangeError);
  assert.throws(() => new BookooDriver(transport, { timeoutMs: Number.NaN }), RangeError);
  assert.throws(() => new BookooDriver(transport, { minWriteGapMs: -1 }), RangeError);
  assert.throws(() => new BookooDriver(transport, { minWriteGapMs: Number.NaN }), RangeError);
  assert.throws(() => new BookooDriver(transport, { now: () => Number.NaN }), TypeError);
});

test('command queue is FIFO, paces writes with default 100 ms gap, and supports gap 0', async () => {
  const clock = new ManualClock();
  const transport = new FakeTransport();
  const { driver } = await ready(transport, clock, { timeoutMs: 1000, minWriteGapMs: 100 });
  await clock.advance(100);
  await driver.tare();
  assert.equal(transport.writes.length, 1);
  assert.equal(transport.writes[0].time, 100);
  transport.writes = [];

  const pending = driver.tare();
  await clock.advance(99);
  assert.equal(transport.writes.length, 0);
  await clock.advance(1);
  await pending;
  assert.equal(transport.writes.length, 1);
  assert.equal(transport.writes[0].time, 200);

  transport.writes = [];
  const queued = Promise.all([driver.tare(), driver.startTimer(), driver.resetTimer()]);
  await clock.advance(1000);
  const results = await queued;
  assert.deepEqual(
    results.map((result) => result.confirmation),
    ['transport', 'transport', 'transport'],
  );
  assert.deepEqual(
    transport.writes.map((write) => write.data[2]),
    [0x01, 0x04, 0x06],
  );
  assert.deepEqual(
    transport.writes.map((write) => write.time),
    [300, 400, 500],
  );
  assert.ok(transport.writes[1].time - transport.writes[0].time >= 100);
  assert.ok(transport.writes[2].time - transport.writes[1].time >= 100);
  await driver.disconnect();

  const zeroClock = new ManualClock();
  const zeroTransport = new FakeTransport();
  const zero = await ready(zeroTransport, zeroClock, { minWriteGapMs: 0, timeoutMs: 1000 });
  const both = await Promise.all([zero.driver.tare(), zero.driver.startTimer()]);
  assert.equal(both[1].confirmation, 'transport');
  assert.deepEqual(
    zeroTransport.writes.map((write) => write.time),
    [0, 0],
  );
  await zero.driver.disconnect();
});

test('next queued command waits for native write completion', async () => {
  const { driver, transport } = await ready();
  const gate = deferred();
  let calls = 0;
  transport.onWrite = () => {
    calls++;
    return calls === 1 ? gate.promise : undefined;
  };
  let firstDone = false;
  const first = driver.tare().then(() => {
    firstDone = true;
  });
  const second = driver.startTimer();
  await turn();
  assert.equal(transport.writes.length, 1);
  assert.equal(firstDone, false);
  gate.resolve();
  await Promise.all([first, second]);
  assert.equal(transport.writes.length, 2);
  assert.deepEqual(
    transport.writes.map((write) => write.data[2]),
    [0x01, 0x04],
  );
  await driver.disconnect();
});

test('firmware query times out and invalidates session without replaying queued work', async () => {
  const clock = new ManualClock();
  const transport = new FakeTransport();
  const { driver } = await ready(transport, clock, { timeoutMs: 25 });
  transport.autoFirmware = false;
  transport.writes = [];
  const rejection = assert.rejects(driver.getFirmwareVersion(), CommandTimeoutError);
  const queued = assert.rejects(driver.tare(), DisconnectedError);
  await clock.advance(25);
  await Promise.all([rejection, queued]);
  assert.equal(transport.writes.length, 1);
  assert.equal(transport.writes[0].data[2], 0x0a);
  assert.equal(driver.isConnected, false);
  assert.equal(driver.isReady, false);
  assert.ok(transport.closeCount >= 1);
});

test('a non-0x0C reply does not complete the firmware query', async () => {
  const clock = new ManualClock();
  const transport = new FakeTransport();
  const { driver } = await ready(transport, clock, { timeoutMs: 25 });
  transport.writes = [];
  transport.onWrite = (data) => {
    if (data[2] === 0x0a) {
      transport.push(measurementFrame({ weight: 500, timer: 100 }));
    }
  };
  const events: DriverEvent[] = [];
  driver.onEvent((event) => events.push(event));
  const rejection = assert.rejects(driver.getFirmwareVersion(), CommandTimeoutError);
  await clock.advance(25);
  await rejection;
  assert.equal(transport.writes.length, 1);
  assert.equal(driver.isConnected, false);
  assert.ok(events.some((event) => event.type === 'measurement'));
  assert.ok(
    !events.some((event) => event.type === 'response' && event.response.kind === 'firmwareVersion'),
  );
});

test('disconnect rejects active and queued work and late callbacks cannot mutate a new session', async () => {
  const { driver, transport } = await ready();
  const old = transport.callbacks[transport.callbacks.length - 1];
  const gate = deferred();
  transport.onWrite = () => gate.promise;
  const active = assert.rejects(driver.tare(), DisconnectedError);
  const queued = assert.rejects(driver.startTimer(), DisconnectedError);
  await turn();
  assert.equal(transport.writes.length, 1);
  await driver.disconnect();
  await Promise.all([active, queued]);
  assert.equal(transport.writes.length, 1);
  assert.equal(driver.isConnected, false);
  assert.equal(driver.isReady, false);
  assert.equal(driver.sample, undefined);

  transport.onWrite = undefined;
  await driver.connect();
  const reinitialization = driver.initialize();
  transport.push(measurementFrame({ weight: 0 }));
  await reinitialization;
  transport.writes = [];
  const events: DriverEvent[] = [];
  driver.onEvent((event) => events.push(event));
  old.onData(measurementFrame({ weight: 9000 }));
  old.onError(new Error('stale transport failure'));
  assert.equal(driver.isConnected, true);
  assert.equal(driver.isReady, true);
  assert.equal(driver.sample?.weightGrams, 0);
  assert.equal(driver.sample?.generation, 3);
  assert.equal(events.filter((event) => event.type === 'measurement').length, 0);
  assert.equal(events.filter((event) => event.type === 'error').length, 0);
  transport.push(measurementFrame({ weight: 1000 }));
  assert.equal(driver.sample?.weightGrams, 10);
  assert.equal(driver.sample?.generation, 3);
  await driver.disconnect();
});

test('disconnect during tx event prevents the native write', async () => {
  const { driver, transport } = await ready();
  let closing: Promise<void> = Promise.resolve();
  driver.onEvent((event) => {
    if (event.type === 'tx') {
      closing = driver.disconnect();
    }
  });
  await assert.rejects(driver.tare(), DisconnectedError);
  await closing;
  assert.equal(transport.writes.length, 0);
  assert.equal(driver.isConnected, false);
});

test('native write failure and transport errors invalidate the session', async () => {
  const { driver, transport } = await ready();
  const events: DriverEvent[] = [];
  driver.onEvent((event) => events.push(event));
  transport.onWrite = () => {
    throw new Error('native failed');
  };
  await assert.rejects(driver.tare(), /native failed/);
  assert.equal(transport.writes.length, 1);
  assert.equal(driver.isConnected, false);
  assert.equal(driver.isReady, false);
  assert.ok(
    events.some((event) => event.type === 'error' && event.error.message === 'native failed'),
  );
  await turn();
  assert.ok(transport.closeCount >= 1);

  const second = await ready();
  const secondEvents: DriverEvent[] = [];
  second.driver.onEvent((event) => secondEvents.push(event));
  const callback = second.transport.callbacks[second.transport.callbacks.length - 1];
  callback.onError(new Error('radio lost'));
  assert.equal(second.driver.isConnected, false);
  assert.equal(second.driver.isReady, false);
  assert.ok(
    secondEvents.some((event) => event.type === 'error' && event.error.message === 'radio lost'),
  );
  await turn();
  assert.ok(second.transport.closeCount >= 1);
});

test('auto-mode, powder, firmware and unknown responses emit response events only', async () => {
  const { driver, transport } = await ready();
  const events: DriverEvent[] = [];
  driver.onEvent((event) => events.push(event));
  transport.push(measurementFrame({ weight: 1234 }));
  const baseline = driver.sample;
  assert.ok(baseline);
  const measurementCount = () => events.filter((event) => event.type === 'measurement').length;
  assert.equal(measurementCount(), 1);

  const autoFrame = encodeFrame(
    0x0d,
    [0x00, 0x00, 0x01, 0xf4, 0x2b, 0x00, 0x04, 0xd2, 0x2b, 0x00, 0x00, 0, 0, 0, 0, 0, 0],
  );
  transport.push(autoFrame);
  const autoEvent = events[events.length - 1];
  assert.equal(autoEvent.type, 'response');
  if (autoEvent.type === 'response') {
    assert.equal(autoEvent.response.kind, 'autoMode');
    if (autoEvent.response.kind === 'autoMode') {
      assert.equal(autoEvent.response.state, 'stopped');
      assert.equal(autoEvent.response.timerMilliseconds, 500);
      assert.equal(autoEvent.response.weightGrams, 12.34);
    }
  }
  assert.equal(measurementCount(), 1);
  assert.deepEqual(driver.sample, baseline);

  transport.push(encodeFrame(0x0f, [0x2b, 0x00, 0x09, 0xc4]));
  const powderEvent = events[events.length - 1];
  assert.equal(powderEvent.type, 'response');
  if (powderEvent.type === 'response') {
    assert.equal(powderEvent.response.kind, 'powderWeight');
    if (powderEvent.response.kind === 'powderWeight') {
      assert.equal(powderEvent.response.weightGrams, 25);
    }
  }
  assert.equal(measurementCount(), 1);
  assert.deepEqual(driver.sample, baseline);

  transport.push(encodeFrame(0x77, [1, 2, 3]));
  const unknownEvent = events[events.length - 1];
  assert.equal(unknownEvent.type, 'response');
  if (unknownEvent.type === 'response') {
    assert.equal(unknownEvent.response.kind, 'unknown');
  }
  assert.equal(measurementCount(), 1);
  assert.deepEqual(driver.sample, baseline);

  transport.push(encodeFrame(0x0c, [0x04, 0x02]));
  const firmwareEvent = events[events.length - 1];
  assert.equal(firmwareEvent.type, 'response');
  if (firmwareEvent.type === 'response') {
    assert.equal(firmwareEvent.response.kind, 'firmwareVersion');
  }
  assert.equal(driver.firmwareVersion?.versionRaw, 0x0402);
  const snapshot = driver.firmwareVersion;
  assert.ok(snapshot);
  snapshot.versionRaw = 999;
  assert.equal(driver.firmwareVersion?.versionRaw, 0x0402);
  assert.equal(measurementCount(), 1);
  assert.deepEqual(driver.sample, baseline);
  await driver.disconnect();
});

test('Mini initialization waits for first valid 0x0B evidence and calls onIdentified after evidence', async () => {
  const transport = new FakeTransport();
  const clock = new ManualClock();
  transport.clock = clock;
  const driver = new BookooDriver(transport, 'BOOKOO_THEMIS_MINI', {
    timeoutMs: 1000,
    minWriteGapMs: 0,
    clock,
  });
  const events: DriverEvent[] = [];
  driver.onEvent((event) => events.push(event));
  await driver.connect();
  assert.equal(driver.model.id, 'BOOKOO_THEMIS_MINI');
  assert.equal(driver.isReady, false);
  let identified = false;
  const initialization = driver.initialize({
    onIdentified: () => {
      identified = true;
      assert.equal(driver.isReady, false);
      assert.ok(driver.sample);
    },
  });
  await turn();
  assert.equal(transport.writes.length, 0);
  assert.equal(identified, false);

  const bad = measurementFrame({ weight: 500 });
  bad[19] ^= 1;
  transport.push(bad);
  transport.push(new Uint8Array(19));
  // Valid Ultra-only frames are not measurement evidence on Mini.
  transport.push(encodeFrame(0x0c, [0x04, 0x00]));
  transport.push(encodeFrame(0x0d, [0, 0, 0, 0, 0x2b, 0, 0, 0, 0x2b, 0, 0, 0, 0, 0, 0, 0, 0]));
  transport.push(encodeFrame(0x0f, [0x2b, 0, 0, 0]));
  assert.equal(identified, false);
  assert.equal(driver.isReady, false);
  assert.equal(driver.sample, undefined);
  assert.ok(events.some((event) => event.type === 'error'));
  assert.ok(events.some((event) => event.type === 'response' && event.response.kind === 'unknown'));
  assert.equal(transport.writes.length, 0);

  transport.push(measurementFrame({ weight: 1234, flow: 45, timer: 2500 }));
  assert.equal(driver.sample?.weightGrams, 12.34);
  assert.equal(driver.sample?.model, 'BOOKOO_THEMIS_MINI');
  assert.equal(driver.isReady, false);
  await assert.rejects(driver.tare(), /initialize/);
  assert.equal(transport.writes.length, 0);
  await initialization;
  assert.equal(identified, true);
  assert.equal(driver.isReady, true);
  assert.ok(events.some((event) => event.type === 'ready' && event.ready));
  assert.equal(driver.sample?.weightGrams, 12.34);
  await driver.disconnect();
});

test('Mini initialization uses a valid 0x0B measurement received between connect and initialize', async () => {
  const transport = new FakeTransport();
  const clock = new ManualClock();
  transport.clock = clock;
  const driver = new BookooDriver(transport, 'BOOKOO_THEMIS_MINI', {
    timeoutMs: 100,
    minWriteGapMs: 0,
    clock,
  });
  await driver.connect();
  transport.push(measurementFrame({ weight: 250 }));
  assert.equal(driver.sample?.weightGrams, 2.5);
  assert.equal(driver.isReady, false);
  let identified = false;
  await driver.initialize({
    onIdentified: () => {
      identified = true;
      assert.equal(driver.isReady, false);
    },
  });
  assert.equal(identified, true);
  assert.equal(driver.isReady, true);
  assert.equal(transport.writes.length, 0);
  assert.equal(driver.sample?.weightGrams, 2.5);
  await driver.disconnect();
});

test('Mini initialization times out and invalidates when only malformed or non-measurement frames arrive', async () => {
  const clock = new ManualClock();
  const transport = new FakeTransport();
  transport.clock = clock;
  const driver = new BookooDriver(transport, 'BOOKOO_THEMIS_MINI', {
    timeoutMs: 25,
    minWriteGapMs: 0,
    clock,
  });
  const events: DriverEvent[] = [];
  driver.onEvent((event) => events.push(event));
  await driver.connect();
  const rejection = assert.rejects(driver.initialize(), CommandTimeoutError);
  await clock.advance(5);
  const bad = measurementFrame({ weight: 500 });
  bad[19] ^= 1;
  transport.push(bad);
  transport.push(measurementFrame({ weight: 500, battery: 101 }));
  transport.push(encodeFrame(0x0c, [0x04, 0x00]));
  await clock.advance(20);
  await rejection;
  assert.equal(driver.isConnected, false);
  assert.equal(driver.isReady, false);
  assert.equal(driver.sample, undefined);
  assert.equal(transport.writes.length, 0);
  assert.ok(transport.closeCount >= 1);
  assert.ok(events.some((event) => event.type === 'error' && event.error instanceof ProtocolError));
  assert.ok(
    events.some((event) => event.type === 'error' && event.error instanceof CommandTimeoutError),
  );
});

test('Mini capabilities reject Ultra-only commands and enforce Mini command ranges', async () => {
  const fresh = new BookooDriver(new FakeTransport(), 'BOOKOO_THEMIS_MINI');
  await assert.rejects(fresh.getFirmwareVersion(), /not supported.*Ultra-only/i);
  await assert.rejects(fresh.setPowderWeight(18.2), /not supported.*Ultra-only/i);

  const { driver, transport } = await ready(
    new FakeTransport(),
    new ManualClock(),
    {},
    'BOOKOO_THEMIS_MINI',
  );
  await assert.rejects(driver.getFirmwareVersion(), /not supported.*0x0A.*Ultra-only/i);
  await assert.rejects(driver.setPowderWeight(18.2), /not supported.*0x0D.*Ultra-only/i);
  assert.equal(transport.writes.length, 0);

  const expected: [() => Promise<unknown>, number[]][] = [
    [() => driver.tare(), [0x03, 0x0a, 0x01, 0x00, 0x00, 0x08]],
    [() => driver.tareAndStartTimer(), [0x03, 0x0a, 0x07, 0x00, 0x00, 0x0e]],
    [() => driver.startTimer(), [0x03, 0x0a, 0x04, 0x00, 0x00, 0x0d]],
    [() => driver.pauseTimer(), [0x03, 0x0a, 0x05, 0x00, 0x00, 0x0c]],
    [() => driver.stopTimer(), [0x03, 0x0a, 0x05, 0x00, 0x00, 0x0c]],
    [() => driver.resetTimer(), [0x03, 0x0a, 0x06, 0x00, 0x00, 0x0f]],
    [() => driver.setFlowSmoothing(false), [0x03, 0x0a, 0x08, 0x00, 0x00, 0x01]],
    [() => driver.setFlowSmoothing(true), [0x03, 0x0a, 0x08, 0x01, 0x00, 0x00]],
    [() => driver.setBeepLevel(0), [0x03, 0x0a, 0x02, 0x00, 0x00, 0x0b]],
    [() => driver.setBeepLevel(4), [0x03, 0x0a, 0x02, 0x00, 0x04, 0x0f]],
    [() => driver.setBeepLevel(5), [0x03, 0x0a, 0x02, 0x00, 0x05, 0x0e]],
    [() => driver.setAutoOffMinutes(5), [0x03, 0x0a, 0x03, 0x00, 0x05, 0x0f]],
    [() => driver.setAutoOffMinutes(30), [0x03, 0x0a, 0x03, 0x00, 0x1e, 0x14]],
    [() => driver.resetAutoOffCountdown(), [0x03, 0x0a, 0x25, 0x00, 0x00, 0x2c]],
  ];
  for (const [invoke, bytes] of expected) {
    const result = (await invoke()) as { confirmation: string };
    assert.equal(result.confirmation, 'transport');
    assert.deepEqual([...transport.writes[transport.writes.length - 1].data], bytes);
  }
  await assert.rejects(driver.setBeepLevel(6), RangeError);
  await assert.rejects(driver.setBeepLevel(-1), RangeError);
  await assert.rejects(driver.setBeepLevel(1.5), RangeError);
  await assert.rejects(driver.setBeepLevel('5' as unknown as number), TypeError);
  await assert.rejects(driver.setAutoOffMinutes(4), RangeError);
  await assert.rejects(driver.setPowderWeight(18.2), /Ultra-only/);
  assert.equal(transport.writes.length, expected.length);

  const off = await driver.requestShutdown();
  assert.equal(off.command, 'requestShutdown');
  assert.equal(off.confirmation, 'transport');
  assert.deepEqual(
    [...transport.writes[transport.writes.length - 1].data],
    [0x03, 0x0a, 0x15, 0x00, 0x00, 0x1c],
  );
  assert.equal(driver.isConnected, false);
  assert.equal(driver.isReady, false);
});

test('Mini treats Ultra-only notification types as unknown without corrupting measurements', async () => {
  const { driver, transport } = await ready(
    new FakeTransport(),
    new ManualClock(),
    {},
    'BOOKOO_THEMIS_MINI',
  );
  const events: DriverEvent[] = [];
  driver.onEvent((event) => events.push(event));
  transport.push(measurementFrame({ weight: 1234, flow: 45 }));
  const baseline = driver.sample;
  assert.ok(baseline);
  assert.equal(baseline.model, 'BOOKOO_THEMIS_MINI');
  assert.equal(baseline.weightGrams, 12.34);
  const measurementCount = () => events.filter((event) => event.type === 'measurement').length;
  assert.equal(measurementCount(), 1);

  transport.push(encodeFrame(0x0c, [0x04, 0x00]));
  transport.push(encodeFrame(0x0d, [9, 0, 0, 0, 0x2b, 0, 0, 0, 0x2b, 0, 0, 0, 0, 0, 0, 0, 0]));
  transport.push(encodeFrame(0x0f, [0x2b, 0x00, 0x09, 0xc4]));
  const unknown = events.filter(
    (event) => event.type === 'response' && event.response.kind === 'unknown',
  );
  assert.equal(unknown.length, 3);
  assert.equal(driver.firmwareVersion, undefined);
  assert.deepEqual(driver.sample, baseline);
  assert.equal(measurementCount(), 1);
  assert.equal(events.filter((event) => event.type === 'error').length, 0);
  await driver.disconnect();
});

test('constructor supports both model overloads and validates transport model', () => {
  const clock = new ManualClock();
  const ultraTransport = new FakeTransport();
  ultraTransport.model = 'BOOKOO_THEMIS_ULTRA';
  const ultra = new BookooDriver(ultraTransport, 'BOOKOO_THEMIS_ULTRA', {
    timeoutMs: 100,
    minWriteGapMs: 0,
    clock,
  });
  assert.equal(ultra.model.id, 'BOOKOO_THEMIS_ULTRA');
  assert.equal(ultra.model.supportsFirmwareQuery, true);
  const miniTransport = new FakeTransport();
  miniTransport.model = 'BOOKOO_THEMIS_MINI';
  const mini = new BookooDriver(miniTransport, 'BOOKOO_THEMIS_MINI', {
    timeoutMs: 100,
    minWriteGapMs: 0,
    clock,
  });
  assert.equal(mini.model.id, 'BOOKOO_THEMIS_MINI');
  assert.equal(mini.model.supportsFirmwareQuery, false);
  assert.throws(() => new BookooDriver(ultraTransport, 'BOOKOO_THEMIS_MINI'), /mismatch/);
  assert.throws(() => new BookooDriver(miniTransport), /mismatch/);
  const legacy = new BookooDriver(new FakeTransport(), {
    timeoutMs: 100,
    minWriteGapMs: 0,
    clock,
  });
  assert.equal(legacy.model.id, 'BOOKOO_THEMIS_ULTRA');
  assert.throws(
    () => new BookooDriver(new FakeTransport(), 'UNKNOWN' as unknown as ModelId),
    TypeError,
  );
  assert.throws(
    () =>
      new BookooDriver(new FakeTransport(), 'BOOKOO_THEMIS_MINI', {
        timeoutMs: 0,
      }),
    RangeError,
  );
});

test('consumer listener exceptions are isolated from parsing and other listeners', async () => {
  const { driver, transport } = await ready();
  const seen: number[] = [];
  driver.onEvent(() => {
    throw new Error('consumer bug');
  });
  driver.onEvent((event) => {
    if (event.type === 'measurement') {
      seen.push(event.sample.weightGrams);
    }
  });
  transport.push(measurementFrame({ weight: 1234 }));
  assert.deepEqual(seen, [12.34]);
  await driver.disconnect();
});
