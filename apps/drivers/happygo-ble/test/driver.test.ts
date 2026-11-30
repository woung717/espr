import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type BleTransport,
  CommandTimeoutError,
  DisconnectedError,
  type DriverClock,
  encodeFrame,
  type Fragment,
  HappyGoDriver,
  systemClock,
  temperatureRange,
} from '../src';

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
class FakeTransport implements BleTransport {
  openCount = 0;
  closeCount = 0;
  writes: { data: Uint8Array; time: number }[] = [];
  openState = false;
  handle: (data: Uint8Array, transport: FakeTransport) => void | Promise<void>;
  data?: (data: Uint8Array) => void;
  error?: (error: Error) => void;
  clock: DriverClock = systemClock;
  constructor(
    handle: (data: Uint8Array, transport: FakeTransport) => void | Promise<void> = () => {},
  ) {
    this.handle = handle;
  }
  async open() {
    this.openCount++;
    this.openState = true;
  }
  async close() {
    this.closeCount++;
    this.openState = false;
  }
  subscribe(onData: (data: Uint8Array) => void, onError: (error: Error) => void) {
    this.data = onData;
    this.error = onError;
    return () => {
      this.data = undefined;
      this.error = undefined;
    };
  }
  async write(data: Uint8Array) {
    if (!this.openState) {
      throw new Error('closed');
    }
    this.writes.push({ data, time: this.clock.now() });
    await this.handle(data, this);
  }
  rx(c: number, p: number[] = [], f: Fragment = 0) {
    this.data?.(encodeFrame(c, p, 0x7e, f));
  }
}
function automatic(data: Uint8Array, t: FakeTransport) {
  const c = data[4];
  if (c === 8) {
    t.rx(c, [0, 1, 65, 1, 66, 0]);
  } else if (c === 0) {
    t.rx(c, [0, 50, 0, 60, 0, 0, 0, 140]);
  } else if (c === 0x16) {
    t.rx(c, [data[5]]);
  } else if (c === 0x15) {
    t.rx(c, [100, 200, 140]);
  } else if (c === 0x17) {
    t.rx(c, [1, 2, 0, 10, 3, 0, 10, 60, 30, 180, 0, 2]);
  } else if (c === 0x24 || c === 5) {
    t.rx(c, [0, 8, 30, 0, 0, 1]);
  } else if (c === 6) {
    t.rx(c, [0, 0, 2, 3]);
  } else {
    t.rx(c, [1]);
  }
}
test('disconnect from TX event prevents sending the cancelled command', async () => {
  const t = new FakeTransport();
  // A native/custom transport may still accept a write until asynchronous close completes.
  t.write = async (data) => {
    t.writes.push({ data, time: t.clock.now() });
  };
  const d = new HappyGoDriver(t, 'PCM03');
  await d.connect();
  let closing: Promise<void> = Promise.resolve();
  d.onEvent((event) => {
    if (event.type === 'tx') {
      closing = d.disconnect();
    }
  });
  await assert.rejects(d.setWork(true, 'hotExtraction'), DisconnectedError);
  await closing;
  assert.equal(t.writes.length, 0);
});
test('every model general controls, matching responses, explicit destructive commands', async () => {
  for (const id of ['PCM03', 'PCM03S', 'PCM03SPRO', 'PCM03SMAX'] as const) {
    const clock = new ManualClock();
    const t = new FakeTransport(automatic),
      d = new HappyGoDriver(t, id, { clock });
    t.clock = clock;
    await d.connect();
    const run = (async () => {
      await d.getDeviceInfo();
      await d.getAppointment();
      await d.getTodayCups();
      await d.getHistory();
      await d.syncTime(new Date('2026-11-09T00:00Z'), 'utc');
      await d.setAppointment({
        mode: 'hotExtraction',
        hour: 9,
        minute: 30,
        tip: 'silent',
        beepIndex: 0,
        enabled: false,
      });
      await d.setTemperature(60);
      await d.setWork(true, 'hotExtraction');
      await d.getDeviceState();
      await d.setWorkParameters({ pressure: 1, soaking: 2, standstill: 3, extraction: 60 });
      await d.clearHistory();
      await d.resetSettings();
    })();
    await clock.advance(20000);
    await run;
    assert.ok(t.writes.every((w) => w.data[0] === 0x7f && w.data[4] !== 0xa0));
    const temperature = t.writes.find((w) => w.data[4] === 0x16);
    assert.equal(temperature.data[5], 140);
    await d.disconnect();
  }
});

test('queue serializes full responses and enforces minimum send interval', async () => {
  const clock = new ManualClock();
  let count = 0;
  const t = new FakeTransport((data, t) => {
    count++;
    clock.setTimeout(() => automatic(data, t), 5);
  });
  t.clock = clock;
  const d = new HappyGoDriver(t, 'PCM03', { clock });
  await d.connect();
  const all = Promise.all([d.getTodayCups(), d.getAppointment(), d.getHistory()]);
  await clock.advance(1000);
  await all;
  assert.equal(count, 3);
  assert.ok(t.writes[1].time - t.writes[0].time >= 170);
  assert.ok(t.writes[2].time - t.writes[1].time >= 170);
  await d.disconnect();
});

test('native write completion and application response are both required', async () => {
  let release: () => void = () => {};
  const t = new FakeTransport((data, t) => {
    automatic(data, t);
    return new Promise((resolve) => {
      release = resolve;
    });
  });
  const clock = new ManualClock();
  const d = new HappyGoDriver(t, 'PCM03', { clock });
  await d.connect();
  let done = false;
  const result = d.getTodayCups().then(() => {
    done = true;
  });
  await clock.advance(10);
  assert.equal(done, false);
  release();
  await result;
  await d.disconnect();
});

test('query response arriving during the resend delay still completes', async () => {
  const clock = new ManualClock();
  const t = new FakeTransport((data, t) => {
    clock.setTimeout(() => t.rx(data[4], [100, 200, 140]), 30);
  });
  t.clock = clock;
  const d = new HappyGoDriver(t, 'PCM03', {
    clock,
    queryAttempts: 2,
    queryTimeoutMs: 20,
    retryDelayMs: 100,
  });
  await d.connect();
  const pending = d.getTemperatureSettings();
  await clock.advance(50);
  const result = await pending;
  assert.equal(result.response.kind, 'temperatureSettings');
  assert.equal(t.writes.length, 1);
  await d.disconnect();
});

test('query resend recovers a dropped response', async () => {
  const clock = new ManualClock();
  let count = 0;
  const t = new FakeTransport((data, t) => {
    count++;
    if (count === 2) {
      clock.setTimeout(() => t.rx(data[4], [100, 200, 140]), 5);
    }
  });
  t.clock = clock;
  const d = new HappyGoDriver(t, 'PCM03', {
    clock,
    queryAttempts: 2,
    queryTimeoutMs: 20,
    retryDelayMs: 5,
  });
  await d.connect();
  const pending = d.getTemperatureSettings();
  await clock.advance(200);
  const result = await pending;
  assert.equal(result.response.kind, 'temperatureSettings');
  assert.equal(t.writes.length, 2);
  assert.ok(t.writes[1].time - t.writes[0].time >= 170);
  await d.disconnect();
});

test('mutating commands are not resent', async () => {
  const t = new FakeTransport();
  const d = new HappyGoDriver(t, 'PCM03', {
    timeoutMs: 30,
    queryAttempts: 3,
    queryTimeoutMs: 20,
  });
  await d.connect();
  await assert.rejects(d.setWork(true, 'hotExtraction'), CommandTimeoutError);
  assert.equal(t.writes.length, 1);
});

test('stop command retries twice at 180ms when the receipt is missing', async () => {
  const clock = new ManualClock();
  const t = new FakeTransport();
  t.clock = clock;
  const d = new HappyGoDriver(t, 'PCM03', { clock, timeoutMs: 1000 });
  await d.connect();
  const pending = d.setWork(false, 'hotExtraction');
  await clock.advance(1000);
  await assert.rejects(pending, CommandTimeoutError);
  assert.equal(t.writes.length, 3);
  assert.ok(t.writes[1].time - t.writes[0].time >= 160);
  assert.ok(t.writes[2].time - t.writes[1].time >= 160);
  await d.disconnect();
});

test('stop command accepts a receipt from a retry', async () => {
  const clock = new ManualClock();
  let writes = 0;
  const t = new FakeTransport((data, t) => {
    writes++;
    if (writes === 2) {
      t.rx(data[4], [1]);
    }
  });
  t.clock = clock;
  const d = new HappyGoDriver(t, 'PCM03', { clock, timeoutMs: 1000 });
  await d.connect();
  const pending = d.setWork(false, 'hotExtraction');
  await clock.advance(1000);
  const result = await pending;
  assert.equal(result.command, 'setWork');
  assert.equal(t.writes.length, 2);
  await d.disconnect();
});

test('unrelated notifications do not complete a command, fragments complete only at final', async () => {
  const t = new FakeTransport((_data, t) => {
    t.rx(0, [0, 50, 0, 60, 0, 0]);
    t.rx(8, [0, 1, 65], 1);
  });
  const clock = new ManualClock();
  const d = new HappyGoDriver(t, 'PCM03', { clock });
  await d.connect();
  let done = false;
  const p = d.getDeviceInfo().then((r) => {
    done = true;
    return r;
  });
  await clock.advance(10);
  assert.equal(done, false);
  assert.equal(d.status.batteryValue, 50);
  t.rx(8, [1, 66, 0], 3);
  const r = await p;
  assert.equal(r.response.kind, 'deviceInfo');
  assert.equal(r.response.kind === 'deviceInfo' ? r.response.hardwareVersion : '', 'A');
  await d.disconnect();
});

test('timeout invalidates queued work, no automatic replay, reconnect waits native close', async () => {
  const clock = new ManualClock();
  const t = new FakeTransport();
  t.clock = clock;
  let closed = false;
  t.close = async () => {
    await clock.sleep(20);
    closed = true;
    t.openState = false;
  };
  const originalOpen = t.open.bind(t);
  t.open = async () => {
    if (t.openCount) {
      assert.equal(closed, true);
    }
    await originalOpen();
  };
  const d = new HappyGoDriver(t, 'PCM03', { clock, timeoutMs: 30 });
  await d.connect();
  const pending = Promise.allSettled([d.setWork(true, 'hotWater'), d.getTodayCups()]);
  await clock.advance(500);
  const results = await pending;
  const [timeout, disconnected] = results;
  assert.equal(timeout.status, 'rejected');
  assert.equal(disconnected.status, 'rejected');
  assert.ok(timeout.status === 'rejected' && timeout.reason instanceof CommandTimeoutError);
  assert.ok(disconnected.status === 'rejected' && disconnected.reason instanceof DisconnectedError);
  assert.equal(t.writes.length, 1);
  assert.equal(d.isConnected, false);
  await d.connect();
  t.handle = automatic;
  await d.getTodayCups();
  const closing = d.disconnect();
  await clock.advance(1000);
  await closing;
});

test('disconnect rejects active/queued commands and clears fragments/status', async () => {
  const t = new FakeTransport();
  const d = new HappyGoDriver(t, 'PCM03');
  await d.connect();
  const both = Promise.allSettled([d.getDeviceInfo(), d.getHistory()]);
  await flush();
  t.rx(8, [0, 1], 1);
  await d.disconnect();
  assert.ok((await both).every((x) => x.status === 'rejected'));
  assert.equal(t.writes.length, 1);
  await d.connect();
  t.handle = automatic;
  assert.equal((await d.getDeviceInfo()).response.kind, 'deviceInfo');
  await d.disconnect();
});

test('malformed matching response reports protocol error, valid response still completes', async () => {
  const clock = new ManualClock();
  const t = new FakeTransport((_data, t) => t.rx(0, [1]));
  const d = new HappyGoDriver(t, 'PCM03', { clock });
  const errors = [];
  d.onEvent((e) => {
    if (e.type === 'error') {
      errors.push(e.error);
    }
  });
  await d.connect();
  const p = d.getDeviceState();
  await clock.advance(5);
  assert.equal(errors.length, 1);
  t.rx(0, [0, 50, 0, 60, 0, 0]);
  await p;
  await d.disconnect();
});

test('write failure rejects pending and queue without unhandled rejections', async () => {
  const t = new FakeTransport(() => {
    throw new Error('native write failed');
  });
  const d = new HappyGoDriver(t, 'PCM03');
  await d.connect();
  const r = await Promise.allSettled([d.getTodayCups(), d.getHistory()]);
  assert.equal(r[0].status, 'rejected');
  assert.match(r[0].status === 'rejected' ? String(r[0].reason) : '', /native write failed/);
  assert.equal(r[1].status, 'rejected');
  assert.equal(d.isConnected, false);
});

test('discovery bounds are used for temperature and work parameter validation', async () => {
  const t = new FakeTransport(automatic),
    d = new HappyGoDriver(t, 'PCM03');
  await d.connect();
  await assert.rejects(d.setTemperature(99, 'fahrenheit'), RangeError);
  assert.deepEqual(
    t.writes.map((x) => x.data[4]),
    [0x15],
  );
  await assert.rejects(
    d.setWorkParameters({ pressure: 3, soaking: 2, standstill: 3, extraction: 60 }),
    RangeError,
  );
  assert.deepEqual(
    t.writes.map((x) => x.data[4]),
    [0x15, 0x17],
  );
  await d.disconnect();
});

test('legacy work settings select three-byte payload without extraction', async () => {
  const t = new FakeTransport((data, t) =>
    data[4] === 0x17 ? t.rx(0x17, [1, 2, 0, 10, 3, 0, 10]) : automatic(data, t),
  );
  const d = new HappyGoDriver(t, 'PCM03');
  await d.connect();
  await d.setWorkParameters({ pressure: 1, soaking: 2, standstill: 3 });
  assert.equal(t.writes.find((x) => x.data[4] === 0x18).data.length, 8);
  assert.equal(t.writes.filter((x) => x.data[4] === 0x17).length, 2);
  await d.disconnect();
});

test('initialize enforces reported model before settings writes', async () => {
  const t = new FakeTransport((_data, t) => t.rx(8, [0, 0, 0, 9, ...Buffer.from('PCM03SMAX')]));
  const d = new HappyGoDriver(t, 'PCM03');
  await d.connect();
  await assert.rejects(d.initialize({ syncClock: true }), /device reports PCM03SMAX/);
  assert.equal(t.writes.length, 1);
  await d.disconnect();
});

test('timeout also covers native write hanging after an immediate device response', async () => {
  const t = new FakeTransport((data, t) => {
    automatic(data, t);
    return new Promise(() => {});
  });
  const d = new HappyGoDriver(t, 'PCM03', { timeoutMs: 30 });
  await d.connect();
  await assert.rejects(d.getTodayCups(), CommandTimeoutError);
  assert.equal(d.isConnected, false);
});

test('native close is reserved before reconnect requested by connection event', async () => {
  const clock = new ManualClock();
  const t = new FakeTransport();
  t.clock = clock;
  let closeFinished = false,
    reconnect: Promise<void> = Promise.resolve();
  const originalOpen = t.open.bind(t);
  t.open = async () => {
    if (t.openCount) {
      assert.equal(closeFinished, true);
    }
    await originalOpen();
  };
  t.close = async () => {
    await clock.sleep(10);
    closeFinished = true;
    t.openState = false;
  };
  const d = new HappyGoDriver(t, 'PCM03', { clock, timeoutMs: 25 });
  await d.connect();
  let once = true;
  d.onEvent((e) => {
    if (e.type === 'connection' && !e.connected && once) {
      once = false;
      reconnect = d.connect();
    }
  });
  const pending = assert.rejects(d.getTodayCups(), CommandTimeoutError);
  await clock.advance(100);
  await pending;
  await reconnect;
  assert.equal(d.isConnected, true);
  const closing = d.disconnect();
  await clock.advance(1000);
  await closing;
});

test('consumer disconnect during frame event prevents stale status update', async () => {
  const t = new FakeTransport(),
    d = new HappyGoDriver(t, 'PCM03');
  await d.connect();
  let closing: Promise<void> = Promise.resolve();
  d.onEvent((e) => {
    if (e.type === 'frame') {
      closing = d.disconnect();
    }
  });
  t.rx(0, [0, 50, 0, 60, 0, 0]);
  await closing;
  assert.equal(d.status, undefined);
});

test('short history response remains an uninterpreted receipt', async () => {
  const t = new FakeTransport((_data, t) => t.rx(6, [1])),
    d = new HappyGoDriver(t, 'PCM03');
  await d.connect();
  assert.equal((await d.clearHistory()).response.kind, 'uninterpreted');
  await d.disconnect();
});

test('captured PCM temperature settings complete the query with minimum before maximum', async () => {
  const transport = new FakeTransport((_bytes, peer) => {
    peer.data(Uint8Array.from([126, 0, 8, 144, 21, 100, 204, 197]));
  });
  const driver = new HappyGoDriver(transport, 'PCM03SMAX', { timeoutMs: 50 });
  await driver.connect();
  try {
    const result = await driver.getTemperatureSettings();
    assert.equal(result.response.kind, 'temperatureSettings');
    assert.equal(result.response.minWire, 100);
    assert.equal(result.response.maxWire, 204);
    assert.equal(result.response.presetWire, 197);
  } finally {
    await driver.disconnect();
  }
});

test('Celsius bounds round like the original app and allow a 96 C maximum', async () => {
  const t = new FakeTransport((data, peer) => {
    if (data[4] === 0x15) {
      peer.rx(0x15, [100, 204, 197]);
    } else {
      automatic(data, peer);
    }
  });
  const d = new HappyGoDriver(t, 'PCM03SMAX');
  await d.connect();
  try {
    assert.deepEqual(temperatureRange(100, 204, 'celsius'), { min: 38, max: 96 });
    assert.deepEqual(temperatureRange(100, 204, 'fahrenheit'), { min: 100, max: 204 });
    await d.getTemperatureSettings();
    await d.setTemperature(96, 'celsius');
    const written = t.writes.filter((w) => w.data[4] === 0x16);
    assert.equal(written.at(-1).data[5], 205);
    await d.setTemperature(204, 'fahrenheit');
    assert.equal(t.writes.filter((w) => w.data[4] === 0x16).at(-1).data[5], 204);
    await assert.rejects(d.setTemperature(97, 'celsius'), RangeError);
    await assert.rejects(d.setTemperature(205, 'fahrenheit'), RangeError);
    assert.equal(t.writes.filter((w) => w.data[4] === 0x16).length, 2);
  } finally {
    await d.disconnect();
  }
});

test('temperature changes pace writes and readbacks for firmware that drops fast commands', async () => {
  const clock = new ManualClock();
  let lastWrite = -Infinity;
  let target = 140;
  const t = new FakeTransport(async (data, peer) => {
    const now = clock.now();
    const gap = now - lastWrite;
    lastWrite = now;
    // Reproduce the physical trace: a fast next command loses its response.
    if (gap < 170) {
      return;
    }
    await clock.sleep(60);
    if (data[4] === 0x16) {
      target = data[5];
      peer.rx(0x16, [target]);
    } else if (data[4] === 0x15) {
      peer.rx(0x15, [100, 204, target]);
    }
  });
  t.clock = clock;
  const d = new HappyGoDriver(t, 'PCM03SMAXP', { clock, timeoutMs: 100 });
  try {
    await d.connect();
    const run = (async () => {
      await d.getTemperatureSettings();
      for (const temperature of [70, 71, 72]) {
        await d.setTemperature(temperature);
        const result = await d.getTemperatureSettings();
        assert.equal(
          result.response.kind === 'temperatureSettings' ? result.response.presetWire : -1,
          Math.round(temperature * 1.8 + 32),
        );
      }
    })();
    await clock.advance(10000);
    await run;
    assert.equal(t.writes.filter((w) => w.data[4] === 0x16).length, 3);
    assert.equal(d.isConnected, true);
  } finally {
    await d.disconnect();
  }
});

test('a lost temperature receipt is verified by a read without replay or disconnect', async () => {
  let target = 140;
  const t = new FakeTransport((data, peer) => {
    if (data[4] === 0x15) {
      peer.rx(0x15, [100, 204, target]);
    }
    if (data[4] === 0x16) {
      target = data[5];
    }
  });
  const d = new HappyGoDriver(t, 'PCM03SMAXP', { timeoutMs: 40 });
  try {
    await d.connect();
    await d.getTemperatureSettings();
    const result = await d.setTemperature(70);
    assert.equal(result.response.kind, 'temperatureSettings');
    assert.equal(result.response.presetWire, 158);
    assert.equal(t.writes.filter((w) => w.data[4] === 0x16).length, 1);
    assert.equal(d.isConnected, true);
  } finally {
    await d.disconnect();
  }
});

test('an ignored temperature write fails verification while retaining a responding link', async () => {
  const t = new FakeTransport((data, peer) => {
    if (data[4] === 0x15) {
      peer.rx(0x15, [100, 204, 140]);
    }
    if (data[4] === 0x16) {
      peer.rx(0x16, [140]);
    } // A stale receipt must not confirm 158 F.
  });
  const d = new HappyGoDriver(t, 'PCM03SMAXP', { timeoutMs: 40 });
  try {
    await d.connect();
    await d.getTemperatureSettings();
    await assert.rejects(d.setTemperature(70), CommandTimeoutError);
    assert.equal(t.writes.filter((w) => w.data[4] === 0x16).length, 1);
    assert.equal(d.isConnected, true);
  } finally {
    await d.disconnect();
  }
});

test('a lost temperature receipt and dead readback still invalidate the link', async () => {
  let reads = 0;
  const t = new FakeTransport((data, peer) => {
    if (data[4] === 0x15 && reads++ === 0) {
      peer.rx(0x15, [100, 204, 140]);
    }
  });
  const d = new HappyGoDriver(t, 'PCM03SMAXP', { timeoutMs: 40 });
  try {
    await d.connect();
    await d.getTemperatureSettings();
    await assert.rejects(d.setTemperature(70), CommandTimeoutError);
    assert.equal(d.isConnected, false);
    assert.equal(t.writes.filter((w) => w.data[4] === 0x16).length, 1);
  } finally {
    await d.disconnect();
  }
});

test('command cooldown starts after a matched response rather than only the prior send', async () => {
  const clock = new ManualClock();
  let readyAt = -Infinity;
  let target = 140;
  const t = new FakeTransport(async (data, peer) => {
    if (clock.now() < readyAt) {
      return;
    }
    await clock.sleep(100);
    if (data[4] === 0x16) {
      target = data[5];
      peer.rx(0x16, [target]);
    } else if (data[4] === 0x15) {
      peer.rx(0x15, [100, 204, target]);
    }
    readyAt = clock.now() + 120;
  });
  t.clock = clock;
  const d = new HappyGoDriver(t, 'PCM03SMAXP', { clock, timeoutMs: 150 });
  try {
    await d.connect();
    const run = (async () => {
      await d.getTemperatureSettings();
      await d.setTemperature(70);
      return d.getTemperatureSettings();
    })();
    await clock.advance(10000);
    const result = await run;
    assert.equal(
      result.response.kind === 'temperatureSettings' ? result.response.presetWire : -1,
      158,
    );
    assert.equal(d.isConnected, true);
  } finally {
    await d.disconnect();
  }
});

test('identity milestone precedes remaining reads and follows model verification', async () => {
  const t = new FakeTransport((data, transport) => {
    if (data[4] === 8) {
      transport.rx(8, [0, 1, 65, 1, 66, 9, ...Buffer.from('PCM03SMAX')]);
    } else {
      automatic(data, transport);
    }
  });
  const d = new HappyGoDriver(t, 'PCM03', { minWriteGapMs: 20 });
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let identified: () => void = () => {};
  const reached = new Promise<void>((resolve) => {
    identified = resolve;
  });
  await d.connect();
  const loading = d.initialize({
    detectModel: true,
    onIdentified: () => {
      assert.equal(d.model.id, 'PCM03SMAX');
      identified();
      return gate;
    },
  });
  try {
    await reached;
    assert.deepEqual(
      t.writes.map((write) => write.data[4]),
      [8],
    );
    release();
    await loading;
  } finally {
    release();
    await loading;
    await d.disconnect();
  }
});
