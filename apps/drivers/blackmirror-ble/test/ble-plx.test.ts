import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BleManager, Device } from 'react-native-ble-plx';
import type { ModelId } from '../src';
import { GATT_2025, GATT_LEGACY } from '../src';
import { fromBase64, toBase64 } from '../src/base64';
import type { PlxOptions } from '../src/ble-plx';
import { identifyAdvertisement, PlxTransport, scanBlackMirror } from '../src/ble-plx';

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
const deferred = <T>() => {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};
interface FakeState {
  writes: { service: string; char: string; value: string; mode: string }[];
  cancelled: string[];
  monitors: {
    service: string;
    char: string;
    callback: (...args: unknown[]) => void;
    transaction?: string;
    subscription?: string;
    removed: boolean;
  }[];
  errors: unknown[];
  stops: number;
  service?: string;
  monitorSetup?: (callback: (...args: unknown[]) => void) => void;
  read?: [string, string];
  disconnect?: (...args: unknown[]) => void;
  scan?: (...args: unknown[]) => void;
}
function fake(model: ModelId = 'BASIC3') {
  const gatt = model === 'OLD_DOUBLE' ? GATT_LEGACY : GATT_2025;
  const state: FakeState = { writes: [], cancelled: [], monitors: [], errors: [], stops: 0 };
  const chars = [
    { uuid: gatt.write, isWritableWithResponse: true, isWritableWithoutResponse: true },
    {
      uuid: gatt.notify,
      isNotifiable: model !== 'OLD_DOUBLE',
      isIndicatable: model === 'OLD_DOUBLE',
    },
  ];
  const device = {
    id: 'scale',
    mtu: 23,
    async discoverAllServicesAndCharacteristics() {
      return device;
    },
    async characteristicsForService(service) {
      state.service = service;
      return chars;
    },
    monitorCharacteristicForService(service, char, callback, transaction, subscription) {
      const entry = { service, char, callback, transaction, subscription, removed: false };
      state.monitors.push(entry);
      state.monitorSetup?.(callback);
      return {
        remove() {
          entry.removed = true;
        },
      };
    },
    async writeCharacteristicWithResponseForService(service, char, value) {
      state.writes.push({ service, char, value, mode: 'withResponse' });
      return {};
    },
    async writeCharacteristicWithoutResponseForService(service, char, value) {
      state.writes.push({ service, char, value, mode: 'withoutResponse' });
      return {};
    },
    async readCharacteristicForService(service, char) {
      state.read = [service, char];
      return { value: toBase64(Uint8Array.of(65)) };
    },
  } as unknown as Device;
  const manager = {
    async connectToDevice() {
      return device;
    },
    onDeviceDisconnected(_id: string, callback: (...args: unknown[]) => void) {
      state.disconnect = callback;
      return { remove() {} };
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
    },
    async stopDeviceScan() {
      state.stops++;
    },
  } as unknown as BleManager;
  const options: PlxOptions = {
    notificationGraceMs: 0,
  };
  const transport = new PlxTransport(manager, 'scale', model, options);
  return { state, device, chars, manager, options, transport };
}
test('new model GATT, explicit notification and Base64 writes', async () => {
  for (const model of ['DOT', 'BASIC3', 'ESPRO'] as const) {
    const { transport, state } = fake(model);
    await transport.open();
    const received = [];
    transport.subscribe(
      (data) => received.push([...data]),
      (error) => assert.fail(error),
    );
    state.monitors[0].callback(null, { value: toBase64(Uint8Array.of(1, 2)) });
    await transport.write(Uint8Array.of(165, 90));
    assert.equal(state.service, GATT_2025.service);
    assert.equal(state.monitors[0].subscription, 'notification');
    assert.deepEqual(received, [[1, 2]]);
    assert.equal(state.writes[0].char, GATT_2025.write);
    assert.deepEqual([...fromBase64(state.writes[0].value)], [165, 90]);
    await transport.close();
    assert.deepEqual(state.cancelled, ['scale']);
  }
});
test('legacy GATT uses indication subscription even if both properties exist', async () => {
  const { transport, chars, state } = fake('OLD_DOUBLE');
  chars[1].isNotifiable = true;
  await transport.open();
  transport.subscribe(
    () => {},
    () => {},
  );
  await transport.write(Uint8Array.of(0));
  assert.equal(state.monitors[0].subscription, 'indication');
  assert.equal(state.writes[0].char, GATT_LEGACY.write);
  assert.deepEqual([...(await transport.read('180a', '2a24'))], [65]);
  await transport.close();
});
test('properties choose fallback write without response and reject unsupported modes', async () => {
  const f = fake();
  f.chars[0].isWritableWithResponse = false;
  await f.transport.open();
  f.transport.subscribe(
    () => {},
    () => {},
  );
  await f.transport.write(Uint8Array.of(0));
  assert.equal(f.state.writes[0].mode, 'withoutResponse');
  await f.transport.close();
  const t = new PlxTransport(f.manager, 'id', 'BASIC3', {
    ...f.options,
    writeMode: 'withResponse',
  });
  await assert.rejects(t.open(), /unsupported/);
});
test('CCCD grace snapshots payload and native error blocks writes', async () => {
  const f = fake();
  const t = new PlxTransport(f.manager, 'scale', 'BASIC3', {
    ...f.options,
    notificationGraceMs: 10,
  });
  await t.open();
  t.subscribe(
    () => {},
    () => {},
  );
  const data = Uint8Array.of(1);
  const writing = t.write(data);
  data[0] = 9;
  await writing;
  assert.deepEqual([...fromBase64(f.state.writes[0].value)], [1]);
  f.state.disconnect?.(new Error('radio lost'));
  await assert.rejects(t.write(data), /radio lost/);
  await t.close();
});
test('oversized commands reject without fragmentation, MTU permits longer names', async () => {
  const { transport, state, device } = fake();
  await transport.open();
  transport.subscribe(
    () => {},
    () => {},
  );
  await assert.rejects(transport.write(new Uint8Array(21)), /ATT payload/);
  assert.equal(state.writes.length, 0);
  device.mtu = 50;
  await transport.write(new Uint8Array(21));
  assert.equal(state.writes.length, 1);
  await transport.close();
});
test('unsubscribe/resubscribe ignores old callbacks and native setup errors are retained', async () => {
  const f = fake();
  await f.transport.open();
  let count = 0;
  const unsubscribe = f.transport.subscribe(
    () => {
      count++;
    },
    () => {},
  );
  const old = f.state.monitors[0];
  unsubscribe();
  f.transport.subscribe(
    () => {
      count++;
    },
    () => {},
  );
  old.callback(null, { value: 'AA==' });
  assert.equal(count, 0);
  f.state.monitors[1].callback(null, { value: 'AA==' });
  assert.equal(count, 1);
  await f.transport.close();
  const g = fake();
  g.state.monitorSetup = (callback) => callback(new Error('CCCD failed'), null);
  await g.transport.open();
  g.transport.subscribe(
    () => {},
    () => {},
  );
  assert.equal(g.state.monitors[0].removed, true);
  await assert.rejects(g.transport.write(Uint8Array.of(1)), /CCCD failed/);
  await g.transport.close();
});
test('close during pending connect releases the late native connection', async () => {
  const f = fake();
  const gate = deferred<Device>();
  f.manager.connectToDevice = () => gate.promise;
  const opening = f.transport.open();
  const rejected = assert.rejects(opening, /cancelled/);
  await f.transport.close();
  gate.resolve(f.device);
  await rejected;
  assert.deepEqual(f.state.cancelled, ['scale']);
});
test('pre-subscription disconnect and stale generation errors cannot escape checks', async () => {
  const f = fake();
  await f.transport.open();
  const old = f.state.disconnect;
  old?.(new Error('lost before CCCD'));
  assert.throws(
    () =>
      f.transport.subscribe(
        () => {},
        () => {},
      ),
    /lost before/,
  );
  await f.transport.close();
  await f.transport.open();
  f.transport.subscribe(
    () => {},
    () => {},
  );
  old(new Error('stale'));
  await f.transport.write(Uint8Array.of(1));
  await f.transport.close();
});
test('shared manager close only targets its own ID', async () => {
  const f = fake();
  const first = new PlxTransport(f.manager, 'scale-A', 'BASIC3', f.options);
  const second = new PlxTransport(f.manager, 'scale-B', 'BASIC3', f.options);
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
});
test('advertising distinguishes company ID/model code and never claims FFF0 alone', () => {
  for (const [code, model] of [
    [1, 'DOT'],
    [2, 'BASIC3'],
    [3, 'ESPRO'],
  ] as const) {
    assert.equal(
      identifyAdvertisement(toBase64(Uint8Array.of(255, 255, 1, code, 8)), ['fff0']).model,
      model,
    );
  }
  assert.equal(identifyAdvertisement(null, ['FFF0']), undefined);
  assert.equal(identifyAdvertisement(toBase64(Uint8Array.of(1, 2, 1, 1)), ['fff0']), undefined);
  assert.equal(identifyAdvertisement(null, ['181d']).confirmed, false);
});
test('scan stops explicitly, ignores callbacks after cancellation and handles errors', async () => {
  const f = fake();
  const seen = [];
  const errors = [];
  const stop = scanBlackMirror(
    f.manager,
    (result) => seen.push(result),
    (error) => errors.push(error),
    100,
  );
  f.state.scan?.(null, {
    manufacturerData: toBase64(Uint8Array.of(255, 255, 1, 3, 1)),
    serviceUUIDs: ['fff0'],
  });
  assert.equal(seen[0].hint.model, 'ESPRO');
  stop();
  stop();
  await turn();
  assert.equal(f.state.stops, 1);
  f.state.scan?.(null, { manufacturerData: null, serviceUUIDs: ['181d'] });
  assert.equal(seen.length, 1);
  const stop2 = scanBlackMirror(
    f.manager,
    () => {},
    (error) => errors.push(error),
    100,
  );
  f.state.scan?.(new Error('scan failed'), null);
  await turn();
  assert.equal(errors.length, 1);
  stop2();
});

test('connection options snapshot preserves the configured write mode', async () => {
  const f = fake();
  const options: Record<string, unknown> = { ...f.options };
  const transport = new PlxTransport(f.manager, 'scale', 'BASIC3', options as PlxOptions);
  options.writeMode = 'invalid';
  await transport.open();
  await transport.close();
});
