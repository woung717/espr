import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BleManager, Device } from 'react-native-ble-plx';
import { encodeFrame, GATT, type ModelId } from '../src';
import { fromBase64, toBase64 } from '../src/base64';
import type { PlxOptions, ScanResult } from '../src/ble-plx';
import { PlxTransport, scanBookoo } from '../src/ble-plx';

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
const deferred = <T>() => {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

interface FakeMonitor {
  service: string;
  char: string;
  callback: (...args: unknown[]) => void;
  transaction?: string;
  subscription?: string;
  removed: boolean;
}

interface FakeState {
  writes: { service: string; char: string; value: string; mode: string }[];
  cancelled: string[];
  monitors: FakeMonitor[];
  disconnectCallbacks: ((...args: unknown[]) => void)[];
  disconnectRemovals: number;
  stops: number;
  service?: string;
  scan?: (...args: unknown[]) => void;
  monitorSetup?: (callback: (...args: unknown[]) => void) => void;
}

function fake() {
  const state: FakeState = {
    writes: [],
    cancelled: [],
    monitors: [],
    disconnectCallbacks: [],
    disconnectRemovals: 0,
    stops: 0,
  };
  const chars = [
    { uuid: GATT.write, isWritableWithResponse: true, isWritableWithoutResponse: true },
    { uuid: GATT.notify, isNotifiable: true },
  ];
  const scanCallbacks: ((error: unknown, device: unknown) => void)[] = [];
  const device = {
    id: 'scale',
    mtu: 23,
    async discoverAllServicesAndCharacteristics() {
      return device;
    },
    async characteristicsForService(service: string) {
      state.service = service;
      return chars;
    },
    monitorCharacteristicForService(
      service: string,
      char: string,
      callback: (...args: unknown[]) => void,
      transaction?: string,
      subscription?: string,
    ) {
      const entry: FakeMonitor = {
        service,
        char,
        callback,
        transaction,
        subscription,
        removed: false,
      };
      state.monitors.push(entry);
      state.monitorSetup?.(callback);
      return {
        remove() {
          entry.removed = true;
        },
      };
    },
    async writeCharacteristicWithResponseForService(service: string, char: string, value: string) {
      state.writes.push({ service, char, value, mode: 'withResponse' });
      return {};
    },
    async writeCharacteristicWithoutResponseForService(
      service: string,
      char: string,
      value: string,
    ) {
      state.writes.push({ service, char, value, mode: 'withoutResponse' });
      return {};
    },
  } as unknown as Device & {
    characteristicsForService: (service: string) => Promise<typeof chars>;
  };
  const manager = {
    async connectToDevice() {
      return device;
    },
    onDeviceDisconnected(_id: string, callback: (...args: unknown[]) => void) {
      state.disconnectCallbacks.push(callback);
      return {
        remove() {
          state.disconnectRemovals++;
        },
      };
    },
    async cancelDeviceConnection(id: string) {
      state.cancelled.push(id);
    },
    async startDeviceScan(
      _services: unknown,
      _options: unknown,
      callback: (...args: unknown[]) => void,
    ) {
      state.scan = callback;
      scanCallbacks.push(callback);
    },
    async stopDeviceScan() {
      state.stops++;
    },
  } as unknown as BleManager;
  const options: PlxOptions = { notificationGraceMs: 0 };
  const transport = new PlxTransport(manager, 'scale', options);
  return { state, device, chars, manager, options, transport };
}

test('PLX adapter uses documented GATT, notification subscription and auto write mode', async () => {
  for (const withResponse of [true, false]) {
    const f = fake();
    f.chars[0].isWritableWithResponse = withResponse;
    await f.transport.open();
    const received: number[][] = [];
    const errors: Error[] = [];
    const unsubscribe = f.transport.subscribe(
      (data) => received.push([...data]),
      (error) => errors.push(error),
    );
    const notification = encodeFrame(0x0b, [0, 0, 1, 1, 0x2b, 0, 0, 100, 0x2b, 0, 10, 80]);
    f.state.monitors[0].callback(null, { value: toBase64(notification) });
    assert.deepEqual(received, [[...notification]]);
    assert.equal(errors.length, 0);
    await f.transport.write(Uint8Array.of(3, 0x0a, 0x01, 0, 0, 8));
    assert.equal(f.state.service, GATT.service);
    assert.equal(f.state.monitors[0].service, GATT.service);
    assert.equal(f.state.monitors[0].char, GATT.notify);
    assert.equal(f.state.monitors[0].subscription, 'notification');
    assert.equal(f.state.writes[0].service, GATT.service);
    assert.equal(f.state.writes[0].char, GATT.write);
    assert.equal(f.state.writes[0].mode, withResponse ? 'withResponse' : 'withoutResponse');
    assert.deepEqual([...fromBase64(f.state.writes[0].value)], [3, 0x0a, 0x01, 0, 0, 8]);
    unsubscribe();
    assert.equal(f.state.monitors[0].removed, true);
    await f.transport.close();
    assert.deepEqual(f.state.cancelled, ['scale']);
    assert.equal(f.state.disconnectRemovals, 1);
  }
});

test('PLX validates options, characteristics and requested write modes', async () => {
  const f = fake();
  assert.throws(() => new PlxTransport(f.manager, ''), TypeError);
  assert.throws(
    () => new PlxTransport(f.manager, 'scale', { writeMode: 'invalid' as unknown as 'auto' }),
    TypeError,
  );
  assert.throws(() => new PlxTransport(f.manager, 'scale', { connectionTimeoutMs: 0 }), RangeError);
  assert.throws(
    () => new PlxTransport(f.manager, 'scale', { notificationGraceMs: -1 }),
    RangeError,
  );
  const withoutResponse = fake();
  withoutResponse.chars[0].isWritableWithResponse = false;
  await withoutResponse.transport.open();
  withoutResponse.transport.subscribe(
    () => {},
    () => {},
  );
  await withoutResponse.transport.write(Uint8Array.of(0));
  assert.equal(withoutResponse.state.writes[0].mode, 'withoutResponse');
  await withoutResponse.transport.close();
  const unsupported = new PlxTransport(withoutResponse.manager, 'scale', {
    writeMode: 'withResponse',
    notificationGraceMs: 0,
  });
  await assert.rejects(unsupported.open(), /unsupported/);

  const missing = fake();
  missing.device.characteristicsForService = async () => [];
  await assert.rejects(missing.transport.open(), /unavailable/);
  const notNotifiable = fake();
  notNotifiable.chars[1].isNotifiable = false;
  await assert.rejects(notNotifiable.transport.open(), /unavailable/);
});

test('PLX enforces ATT payload limits, snapshots writes and supports one subscriber', async () => {
  const f = fake();
  await f.transport.open();
  f.transport.subscribe(
    () => {},
    () => {},
  );
  assert.throws(
    () =>
      f.transport.subscribe(
        () => {},
        () => {},
      ),
    /one subscriber/,
  );
  await assert.rejects(f.transport.write(new Uint8Array(21)), RangeError);
  await assert.rejects(f.transport.write(new Uint8Array(0)), RangeError);
  assert.equal(f.state.writes.length, 0);
  const data = new Uint8Array(20).fill(1);
  const writing = f.transport.write(data);
  data[0] = 9;
  await writing;
  assert.equal(fromBase64(f.state.writes[0].value)[0], 1);
  f.device.mtu = 50;
  await f.transport.write(new Uint8Array(21).fill(2));
  assert.equal(f.state.writes.length, 2);
  await f.transport.close();
});

test('PLX stale subscription callbacks are ignored and monitor failures are retained', async () => {
  const f = fake();
  await f.transport.open();
  const received: number[][] = [];
  const errors: Error[] = [];
  const off = f.transport.subscribe(
    () => {
      received.push([1]);
    },
    (error) => errors.push(error),
  );
  const old = f.state.monitors[0];
  off();
  f.transport.subscribe(
    (data) => received.push([...data]),
    (error) => errors.push(error),
  );
  old.callback(null, { value: 'AQ==' });
  old.callback(new Error('stale monitor failure'), null);
  assert.equal(received.length, 0);
  assert.equal(errors.length, 0);
  f.state.monitors[1].callback(null, { value: 'Ag==' });
  assert.deepEqual(received, [[2]]);
  await f.transport.close();

  const g = fake();
  g.state.monitorSetup = (callback) => callback(new Error('CCCD failed'), null);
  await g.transport.open();
  const gErrors: Error[] = [];
  g.transport.subscribe(
    () => {},
    (error) => gErrors.push(error),
  );
  assert.equal(g.state.monitors[0].removed, true);
  assert.equal(gErrors.length, 1);
  await assert.rejects(g.transport.write(Uint8Array.of(1)), /CCCD failed/);
  assert.equal(g.state.writes.length, 0);
  await g.transport.close();
});

test('PLX handles pre-subscription disconnect, stale generation errors and native failures', async () => {
  const f = fake();
  await f.transport.open();
  const oldDisconnect = f.state.disconnectCallbacks[0];
  oldDisconnect(new Error('lost before CCCD'));
  assert.throws(
    () =>
      f.transport.subscribe(
        () => {},
        () => {},
      ),
    /lost before CCCD/,
  );
  await f.transport.close();
  await f.transport.open();
  f.transport.subscribe(
    () => {},
    () => {},
  );
  oldDisconnect(new Error('stale'));
  await f.transport.write(Uint8Array.of(1));
  const currentDisconnect = f.state.disconnectCallbacks[f.state.disconnectCallbacks.length - 1];
  currentDisconnect(new Error('radio lost'));
  await assert.rejects(f.transport.write(Uint8Array.of(2)), /radio lost/);
  await f.transport.close();
});

test('PLX close during pending connect cancels and releases the late native connection', async () => {
  const f = fake();
  const gate = deferred<Device>();
  f.manager.connectToDevice = () => gate.promise;
  const opening = f.transport.open();
  const rejected = assert.rejects(opening, /cancelled|ended/);
  await f.transport.close();
  gate.resolve(f.device);
  await rejected;
  assert.deepEqual(f.state.cancelled, ['scale']);
});

test('PLX shared manager close only targets its own device ID', async () => {
  const f = fake();
  const first = new PlxTransport(f.manager, 'scale-A', f.options);
  const second = new PlxTransport(f.manager, 'scale-B', f.options);
  await first.open();
  await second.open();
  second.subscribe(
    () => {},
    () => {},
  );
  await first.close();
  await second.write(Uint8Array.of(1));
  assert.deepEqual(f.state.cancelled, ['scale-A']);
  await second.close();
  assert.deepEqual(f.state.cancelled, ['scale-A', 'scale-B']);
});

test('PLX snapshots options and validates scan durations', async () => {
  const f = fake();
  const options: Record<string, unknown> = { ...f.options };
  const transport = new PlxTransport(f.manager, 'scale', options as PlxOptions);
  options.writeMode = 'invalid';
  await transport.open();
  await transport.close();
  assert.throws(
    () =>
      scanBookoo(
        f.manager,
        () => {},
        () => {},
        0,
      ),
    RangeError,
  );
  assert.throws(
    () =>
      scanBookoo(
        f.manager,
        () => {},
        () => {},
        Number.NaN,
      ),
    RangeError,
  );
});

test('PLX exposes the optional model assertion and exposes it to driver validation', async () => {
  const f = fake();
  const mini = new PlxTransport(f.manager, 'scale', {
    model: 'BOOKOO_THEMIS_MINI',
    notificationGraceMs: 0,
  });
  assert.equal(mini.model, 'BOOKOO_THEMIS_MINI');
  await mini.open();
  await mini.close();
  const ultra = new PlxTransport(f.manager, 'scale', {
    model: 'BOOKOO_THEMIS_ULTRA',
    notificationGraceMs: 0,
  });
  assert.equal(ultra.model, 'BOOKOO_THEMIS_ULTRA');
  await ultra.open();
  await ultra.close();
  assert.throws(
    () =>
      new PlxTransport(f.manager, 'scale', {
        model: 'UNKNOWN' as unknown as ModelId,
      }),
    TypeError,
  );
  assert.equal(new PlxTransport(f.manager, 'scale', f.options).model, undefined);
});

test('scanBookoo filters Ultra and Mini names, cancels cleanly and reports errors', async () => {
  let scanCallback: ((error: unknown, device: unknown) => void) | undefined;
  let stops = 0;
  const found: ScanResult[] = [];
  const errors: unknown[] = [];
  const calls: unknown[][] = [];
  const manager = {
    async startDeviceScan(
      _services: unknown,
      _options: unknown,
      callback: (...args: unknown[]) => void,
    ) {
      calls.push([_services, _options]);
      scanCallback = callback;
    },
    async stopDeviceScan() {
      stops++;
    },
  } as unknown as BleManager;
  const stop = scanBookoo(
    manager,
    (result) => found.push(result),
    (error) => errors.push(error),
  );
  assert.deepEqual(calls[0], [null, { allowDuplicates: true }]);
  scanCallback?.(null, {
    localName: 'BOOKOO_SC U ABCD',
    name: null,
    serviceUUIDs: ['0ffe'],
  });
  scanCallback?.(null, {
    localName: null,
    name: 'BOOKOO_SC 1234',
    serviceUUIDs: ['0ffe'],
  });
  scanCallback?.(null, { localName: null, name: null, serviceUUIDs: ['0ffe'] });
  scanCallback?.(null, {
    localName: 'OOKOO_SC_U_1234',
    name: null,
    serviceUUIDs: [],
  });
  scanCallback?.(null, {
    localName: 'ookoo_sc_5678',
    name: null,
    serviceUUIDs: null,
  });
  scanCallback?.(null, {
    localName: 'BOOKOO_SC_abcd',
    name: null,
    serviceUUIDs: ['0ffe'],
  });
  scanCallback?.(null, {
    localName: 'bookoo_sc u abcd',
    name: 'ignored',
    serviceUUIDs: null,
  });
  scanCallback?.(null, {
    localName: 'BOOKOO_SC_U',
    name: null,
    serviceUUIDs: ['0ffe'],
  });
  assert.deepEqual(
    found.map((result) => result.hint.model),
    [
      'BOOKOO_THEMIS_ULTRA',
      'BOOKOO_THEMIS_MINI',
      'BOOKOO_THEMIS_ULTRA',
      'BOOKOO_THEMIS_MINI',
      'BOOKOO_THEMIS_MINI',
      'BOOKOO_THEMIS_ULTRA',
    ],
  );
  stop();
  stop();
  await turn();
  assert.equal(stops, 1);
  scanCallback?.(null, { localName: 'BOOKOO_SC U LATE', name: null, serviceUUIDs: ['0ffe'] });
  assert.equal(found.length, 6);
  assert.equal(errors.length, 0);

  const errorManager = {
    async startDeviceScan(
      _services: unknown,
      _options: unknown,
      callback: (...args: unknown[]) => void,
    ) {
      scanCallback = callback;
    },
    async stopDeviceScan() {
      stops++;
    },
  } as unknown as BleManager;
  const stopError = scanBookoo(
    errorManager,
    () => {},
    (error) => errors.push(error),
    10000,
  );
  scanCallback?.(new Error('scan failed'), null);
  await turn();
  assert.equal(errors.length, 1);
  assert.match(String(errors[0]), /scan failed/);
  stopError();
  stopError();
  assert.equal(stops, 2);

  const rejectedManager = {
    async startDeviceScan() {
      throw new Error('scan unavailable');
    },
    async stopDeviceScan() {
      stops++;
    },
  } as unknown as BleManager;
  scanBookoo(
    rejectedManager,
    () => {},
    (error) => errors.push(error),
  );
  await turn();
  assert.equal(errors.length, 2);
  assert.match(String(errors[1]), /scan unavailable/);
  assert.equal(stops, 3);
});
