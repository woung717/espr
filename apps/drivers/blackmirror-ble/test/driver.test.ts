import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BlackMirrorDriver,
  type BleTransport,
  crc16,
  DeviceRejectedError,
  type DriverClock,
  decodeFrame,
  encodeText,
  type ModelId,
} from '../src';

function rx(code: number, payload: Iterable<number>, op: number = 2) {
  const values = [...payload];
  const data = Uint8Array.from([165, 90, op, code, 0, values.length, ...values, 0, 0]);
  const crc = crc16(data.subarray(0, -2));
  data[data.length - 2] = crc >> 8;
  data[data.length - 1] = crc & 255;
  return data;
}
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
const flush = async () => {
  for (let i = 0; i < 50; i++) {
    await Promise.resolve();
  }
};
class Fake implements BleTransport {
  writes: Uint8Array[] = [];
  callbacks: ((data: Uint8Array) => void)[] = [];
  openCount = 0;
  closed = 0;
  unit = 0;
  data: (data: Uint8Array) => void = () => {};
  error: (error: Error) => void = () => {};
  onWrite?: (data: Uint8Array) => void | Promise<void>;
  firmwareName?: string;
  async open() {
    this.openCount++;
  }
  async close() {
    this.closed++;
  }
  subscribe(onData: (data: Uint8Array) => void, onError: (error: Error) => void) {
    this.data = onData;
    this.error = onError;
    this.callbacks.push(onData);
    return () => {};
  }
  async read(_service: string, char: string) {
    return encodeText(char.includes('2a24') ? 'TES08' : 'test');
  }
  async write(data: Uint8Array) {
    this.writes.push(data.slice());
    if (this.onWrite) {
      return this.onWrite(data);
    }
    this.answer(data);
  }
  answer(data: Uint8Array) {
    if (data[0] !== 165) {
      return;
    }
    const frame = decodeFrame(data);
    if (frame.op === 3) {
      if (frame.command === 6) {
        this.unit = frame.payload[0];
      }
      this.data(rx(frame.command, [1], 3));
      return;
    }
    const payload = {
      19: [...encodeText(this.firmwareName ?? 'TES016')],
      6: [this.unit],
      5: [3, 90],
      2: [3],
      8: [1, 0],
      24: [10],
    }[frame.command] ?? [1];
    this.data(rx(frame.command, payload));
  }
}
async function ready(model: ModelId = 'BASIC3', options: Record<string, unknown> = {}) {
  const transport = new Fake();
  transport.firmwareName = ({ DOT: 'TES017', ESPRO: 'TES015', BASIC3: 'TES016' } as const)[
    model as 'DOT' | 'ESPRO' | 'BASIC3'
  ];
  const driver = new BlackMirrorDriver(transport, model, {
    timeoutMs: 100,
    minWriteGapMs: 0,
    ...options,
  });
  await driver.connect();
  await driver.initialize();
  transport.writes = [];
  return { driver, transport };
}
test('initialize and common control commands for all four models', async () => {
  for (const model of ['DOT', 'BASIC3', 'ESPRO', 'OLD_DOUBLE'] as const) {
    const { driver, transport } = await ready(model);
    assert.equal(driver.isReady, true);
    for (const method of ['tare', 'startTimer', 'pauseTimer', 'resetTimer']) {
      const result = await driver[method]();
      assert.equal(result.confirmation, model === 'OLD_DOUBLE' ? 'transport' : 'protocol');
    }
    if (model === 'OLD_DOUBLE') {
      assert.deepEqual(
        transport.writes.map((b) => [...b]),
        [[0], [8], [9], [10]],
      );
    } else {
      assert.deepEqual(
        transport.writes.map((b) => [decodeFrame(b).command, [...decodeFrame(b).payload]]),
        [
          [13, [0, 0]],
          [2, [1]],
          [2, [2]],
          [2, [3]],
        ],
      );
    }
    await driver.disconnect();
  }
});
test('controls are gated by initialization and model identity', async () => {
  const transport = new Fake();
  const driver = new BlackMirrorDriver(transport, 'DOT', { minWriteGapMs: 0 });
  await driver.connect();
  await assert.rejects(driver.tare(), /initialize/);
  await assert.rejects(driver.initialize(), /reports TES016/);
  assert.equal(driver.isConnected, false);
  assert.throws(
    () => new BlackMirrorDriver({ model: 'ESPRO' } as unknown as BleTransport, 'BASIC3'),
    /mismatch/,
  );
});
test('unknown units and malformed initialization replies cannot mark ready', async () => {
  const t = new Fake();
  t.unit = 9;
  const d = new BlackMirrorDriver(t, 'BASIC3', { timeoutMs: 30, minWriteGapMs: 0 });
  await d.connect();
  await assert.rejects(d.initialize(), /Unknown device unit/);
  assert.equal(d.isReady, false);
});
test('measurement units, monotonic timestamps, snapshots and model-specific sensors', async () => {
  let clock = 100;
  const { driver, transport } = await ready('BASIC3', { now: () => clock });
  const payload = [0, 0, 1, 104, 0, 25, 0, 42, 0];
  transport.data(rx(1, payload));
  assert.equal(driver.sample.weightGrams, 36);
  assert.equal(driver.sample.flowGramsPerSecond, 2.5);
  const copy = driver.sample;
  copy.measurement.weight = 1000;
  assert.equal(driver.sample.measurement.weight, 36);
  clock = 99;
  transport.data(rx(1, payload));
  assert.equal(driver.sample.receivedAtMonotonicMs, 100);
  await driver.disconnect();
  const legacy = await ready('OLD_DOUBLE');
  const bytes = Buffer.alloc(9);
  bytes[0] = 16;
  bytes.writeInt32LE(2500, 1);
  bytes.writeInt32LE(1500, 5);
  legacy.transport.data(bytes);
  assert.equal(legacy.driver.sample.weightGrams, null);
  legacy.driver.selectLegacySensor('down');
  legacy.transport.data(bytes);
  assert.equal(legacy.driver.sample.weightGrams, 150);
  legacy.driver.selectLegacySensor('up');
  legacy.transport.data(bytes);
  assert.equal(legacy.driver.sample.weightGrams, 100);
  await legacy.driver.disconnect();
});
test('unit transitions suppress scaled samples until readback', async () => {
  const { driver, transport } = await ready();
  const gate = deferred();
  let unitQuery: Uint8Array | undefined;
  transport.onWrite = (data) => {
    const frame = decodeFrame(data);
    if (frame.op === 3) {
      transport.answer(data);
      return;
    }
    unitQuery = data;
    return gate.promise;
  };
  const change = driver.setUnit('oz');
  assert.equal(driver.weightUnit, null);
  assert.equal(driver.isReady, false);
  await turn();
  transport.data(rx(1, [0, 0, 0, 100, 0, 1, 0, 1]));
  assert.equal(driver.sample.weightGrams, null);
  transport.answer(unitQuery);
  gate.resolve();
  await change;
  transport.data(rx(1, [0, 0, 0, 100, 0, 1, 0, 1]));
  assert.equal(driver.sample.weightGrams, 28.349523125);
  assert.equal(driver.isReady, true);
  await driver.disconnect();
});
test('waits for native completion even if ACK arrives first', async () => {
  const { driver, transport } = await ready();
  const gate = deferred();
  transport.onWrite = (data) => {
    transport.answer(data);
    return transport.writes.length === 1 ? gate.promise : undefined;
  };
  let finished = false;
  const first = driver.startTimer().then(() => {
    finished = true;
  });
  const second = driver.pauseTimer();
  await turn();
  assert.equal(transport.writes.length, 1);
  assert.equal(finished, false);
  gate.resolve();
  await Promise.all([first, second]);
  assert.equal(transport.writes.length, 2);
  await driver.disconnect();
});
test('negative ACK rejects only that command and next queued command continues', async () => {
  const { driver, transport } = await ready();
  transport.onWrite = (data) => {
    const f = decodeFrame(data);
    transport.data(rx(f.command, [transport.writes.length === 1 ? 0 : 1], 3));
  };
  const first = driver.tare();
  const second = driver.startTimer();
  await assert.rejects(first, DeviceRejectedError);
  await second;
  assert.equal(driver.isConnected, true);
  await driver.disconnect();
});
test('queries are resent once after the original 1500ms response wait', async () => {
  const clock = new ManualClock();
  const { driver, transport } = await ready('BASIC3', { timeoutMs: 5000, clock });
  let writes = 0;
  transport.onWrite = (data) => {
    writes += 1;
    if (writes === 1) {
      return; // Transport write succeeded but the answer is swallowed.
    }
    transport.answer(data);
  };
  const pending = driver.getTimer();
  await clock.advance(4000);
  const result = await pending;
  assert.equal(result.confirmation, 'protocol');
  assert.equal(transport.writes.length, 2);
  await driver.disconnect();
});

test('a late first-attempt answer resolves the resent query without a third write', async () => {
  const clock = new ManualClock();
  const { driver, transport } = await ready('BASIC3', { timeoutMs: 5000, clock });
  let writes = 0;
  transport.onWrite = () => {
    writes += 1;
    if (writes === 1) {
      // The answer to the first attempt arrives during the retry wait window.
      clock.setTimeout(() => transport.data(rx(2, [3])), 1700);
    }
  };
  const pending = driver.getTimer();
  await clock.advance(4000);
  const result = await pending;
  assert.equal(result.confirmation, 'protocol');
  assert.equal(transport.writes.length, 2);
  await driver.disconnect();
});

test('timeout invalidates current and queued commands without mutation replay', async () => {
  const clock = new ManualClock();
  const { driver, transport } = await ready('BASIC3', { timeoutMs: 25, clock });
  transport.onWrite = () => new Promise(() => {});
  const pending = Promise.allSettled([driver.tare(), driver.startTimer()]);
  await clock.advance(500);
  const results = await pending;
  assert.deepEqual(
    results.map((r) => r.status),
    ['rejected', 'rejected'],
  );
  assert.equal(driver.isConnected, false);
  assert.equal(transport.writes.length, 1);
});
test('disconnect rejects writes immediately and stale callbacks cannot change a new session', async () => {
  const { driver, transport } = await ready();
  const old = transport.data;
  transport.onWrite = () => new Promise(() => {});
  const pending = driver.tare();
  const rejected = assert.rejects(pending);
  await turn();
  await driver.disconnect();
  await rejected;
  transport.onWrite = undefined;
  await driver.connect();
  await driver.initialize();
  old(rx(6, [1]));
  assert.equal(driver.weightUnit, 'g');
  old(rx(19, [...encodeText('TES015')]));
  assert.equal(driver.isConnected, true);
  await driver.disconnect();
});
test('disconnect from a TX event prevents the native write', async () => {
  const { driver, transport } = await ready();
  driver.onEvent((e) => {
    if (e.type === 'tx') {
      void driver.disconnect();
    }
  });
  await assert.rejects(driver.tare());
  assert.equal(transport.writes.length, 0);
});
test('failed native writes cannot succeed from a preceding ACK', async () => {
  const { driver, transport } = await ready();
  transport.onWrite = (data) => {
    transport.answer(data);
    throw new Error('native failed');
  };
  await assert.rejects(driver.tare(), /native failed/);
  assert.equal(driver.isConnected, false);
});
test('capability guards, advanced commands and input validation', async () => {
  const { driver, transport } = await ready('ESPRO');
  await driver.setBrightness(70);
  await driver.setModeStage(3, 5);
  await driver.setPrecisionRaw(10);
  await driver.setTimingStandbyRaw(300);
  await driver.setSensitivityRaw(4);
  await driver.setRatioEnabled(true);
  await driver.clearPowderWeight();
  await driver.recordPowderWeight();
  await driver.setPowderWeight(18.25);
  await driver.setName('저울');
  await driver.setSound(false);
  const frames = transport.writes.map((data) => decodeFrame(data));
  assert.deepEqual([...frames[3].payload], [1, 44, 0, 0]);
  assert.deepEqual([...frames[8].payload], [4, 0, 0, 0, 182]);
  for (const fn of [
    () => driver.setBrightness(101),
    () => driver.setModeStage(1, 1),
    () => driver.setPowderWeight(NaN),
    // @ts-expect-error asserting the runtime guard for an unsupported precision
    () => driver.setPrecisionRaw(3),
    () => driver.setName('\0'),
  ]) {
    await assert.rejects(fn);
  }
  await driver.disconnect();
  const dot = await ready('DOT');
  await assert.rejects(dot.driver.setBrightness(50));
  await assert.rejects(dot.driver.getSaturation());
  await assert.rejects(dot.driver.setSound(true));
  await dot.driver.disconnect();
  const legacy = await ready('OLD_DOUBLE');
  await assert.rejects(legacy.driver.getUnit());
  await legacy.driver.setName('한');
  assert.deepEqual([...legacy.transport.writes[0]], [11, 3, ...encodeText('한')]);
  await legacy.driver.disconnect();
});
test('DOT parses frames with mismatching CRC; the original app skips the DOT CRC branch', async () => {
  const { driver, transport } = await ready('DOT', { timeoutMs: 25 });
  const errors = [];
  driver.onEvent((e) => {
    if (e.type === 'error') {
      errors.push(e.error);
    }
  });
  transport.onWrite = () => {
    const bad = rx(19, [...encodeText('TES017')], 2);
    bad[bad.length - 1] ^= 1;
    transport.data(bad);
  };
  await driver.getModel();
  assert.equal(errors.length, 0);
  await driver.disconnect();
});

test('BASIC3 reports CRC mismatches but still parses the frame like the original app', async () => {
  const { driver, transport } = await ready('BASIC3', { timeoutMs: 25 });
  const errors = [];
  driver.onEvent((e) => {
    if (e.type === 'error') {
      errors.push(e.error);
    }
  });
  transport.onWrite = () => {
    const bad = rx(13, [1], 3);
    bad[bad.length - 1] ^= 1;
    transport.data(bad);
  };
  const result = await driver.tare();
  assert.equal(result.confirmation, 'protocol');
  assert.equal(errors.length, 1);
  assert.match(String(errors[0]), /CRC mismatch/);
  await driver.disconnect();
});

test('malformed matching packet and unrelated response never complete a command', async () => {
  const { driver, transport } = await ready('DOT', { timeoutMs: 25 });
  const errors = [];
  driver.onEvent((e) => {
    if (e.type === 'error') {
      errors.push(e.error);
    }
  });
  transport.onWrite = () => {
    transport.data(rx(19, [], 3));
    transport.data(rx(2, [1], 3));
  };
  await assert.rejects(driver.getModel(), /timed out/);
  assert.ok(errors.length >= 2);
  await driver.disconnect();
});
test('legacy initialization verifies model and requires readable standard information', async () => {
  const transport = new Fake();
  transport.read = async () => encodeText('OTHER');
  const driver = new BlackMirrorDriver(transport, 'OLD_DOUBLE', { minWriteGapMs: 0 });
  await driver.connect();
  await assert.rejects(driver.initialize(), /Expected TES08/);
  assert.equal(driver.isReady, false);
});

test('non-03 reports are decoded but only op02 completes a query', async () => {
  const { driver, transport } = await ready();
  let finished = false;
  transport.onWrite = () => {
    transport.data(rx(2, [1], 1));
    transport.data(rx(1, [0, 0, 1, 104, 0, 25, 0, 42], 1));
  };
  const pending = driver.getTimer().then(() => {
    finished = true;
  });
  await turn();
  assert.equal(finished, false);
  assert.equal(driver.sample.weightGrams, 36);
  transport.data(rx(2, [1], 2));
  await pending;
  await driver.disconnect();
});

test('powerOff prevents subsequent mutations and closes only after native completion', async () => {
  const { driver, transport } = await ready();
  const gate = deferred();
  transport.onWrite = () => gate.promise;
  const off = driver.powerOff();
  assert.equal(driver.isReady, false);
  await assert.rejects(driver.startTimer(), /initialize/);
  await turn();
  assert.equal(driver.isConnected, true);
  gate.resolve();
  assert.equal((await off).confirmation, 'transport');
  assert.equal(driver.isConnected, false);
  assert.equal(decodeFrame(transport.writes[0]).command, 11);
});

test('automatic model detection preserves a partial next frame when changing CRC policy', async () => {
  const transport = new Fake();
  const unit = rx(6, [0]);
  transport.onWrite = (bytes) => {
    const frame = decodeFrame(bytes);
    if (frame.command === 19) {
      const model = rx(19, [...encodeText('TES017')]);
      transport.data(Uint8Array.from([...model, ...unit.slice(0, 3)]));
    } else if (frame.command === 6) {
      transport.data(unit.slice(3));
    } else {
      transport.answer(bytes);
    }
  };
  const driver = new BlackMirrorDriver(transport, 'BASIC3', { timeoutMs: 100, minWriteGapMs: 0 });
  await driver.connect();
  try {
    await driver.initialize({ detectModel: true });
    assert.equal(driver.model.id, 'DOT');
    assert.equal(driver.isReady, true);
  } finally {
    await driver.disconnect();
  }
});

test('identity milestone allows connection display before unit and telemetry initialization', async () => {
  const t = new Fake();
  const d = new BlackMirrorDriver(t, 'DOT', { minWriteGapMs: 0 });
  const gate = deferred();
  const identified = deferred();
  await d.connect();
  const loading = d.initialize({
    detectModel: true,
    onIdentified: () => {
      assert.equal(d.model.id, 'BASIC3');
      identified.resolve();
      return gate.promise;
    },
  });
  try {
    await identified.promise;
    assert.deepEqual(
      t.writes.map((write) => decodeFrame(write).command),
      [19],
    );
    assert.equal(d.isReady, false);
    gate.resolve();
    await loading;
    assert.equal(d.isReady, true);
  } finally {
    gate.resolve();
    await loading;
    await d.disconnect();
  }
});
