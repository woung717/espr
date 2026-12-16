import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BleManager, Device } from 'react-native-ble-plx';
import { DEFAULT_MODEL, GATT, MODEL_IDS, type ModelId } from '../src';
import { fromBase64, toBase64 } from '../src/base64';
import type { PlxOptions } from '../src/ble-plx';
import { identifyAdvertisement, PlxTransport, scanFelicita } from '../src/ble-plx';

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
const deferred = <T>() => {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};
interface FakeCharacteristic {
  uuid: string;
  isNotifiable: boolean;
  isIndicatable?: boolean;
  isWritableWithResponse: boolean;
  isWritableWithoutResponse: boolean;
}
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
  disconnect?: (...args: unknown[]) => void;
  scan?: (...args: unknown[]) => void;
}
function fake(options: PlxOptions = { notificationGraceMs: 0 }, model: ModelId = DEFAULT_MODEL) {
  const state: FakeState = { writes: [], cancelled: [], monitors: [], errors: [], stops: 0 };
  const characteristic: FakeCharacteristic = {
    uuid: GATT.write,
    isNotifiable: true,
    isWritableWithResponse: true,
    isWritableWithoutResponse: true,
  };
  const chars: FakeCharacteristic[] = [characteristic];
  const device = {
    id: 'scale',
    mtu: 23,
    name: 'FELICITA',
    localName: 'FELICITA',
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
      const entry = {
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
  const transport = new PlxTransport(manager, 'scale', model, options);
  return { state, device, chars, characteristic, manager, transport };
}

test('FFE1 is used for notification subscription and Base64 command writes', async () => {
  const f = fake();
  await f.transport.open();
  assert.equal(f.state.service, GATT.service);
  const received: number[][] = [];
  f.transport.subscribe(
    (data) => received.push([...data]),
    (error) => assert.fail(error),
  );
  assert.equal(f.state.monitors[0].subscription, 'notification');
  assert.equal(f.state.monitors[0].char, GATT.notify);
  f.state.monitors[0].callback(null, { value: toBase64(Uint8Array.of(1, 2)) });
  await f.transport.write(Uint8Array.of(0x54));
  assert.deepEqual(received, [[1, 2]]);
  assert.equal(f.state.writes[0].service, GATT.service);
  assert.equal(f.state.writes[0].char, GATT.write);
  assert.equal(f.state.writes[0].mode, 'withResponse');
  assert.deepEqual([...fromBase64(f.state.writes[0].value)], [0x54]);
  await f.transport.close();
  assert.deepEqual(f.state.cancelled, ['scale']);
  assert.equal(f.state.monitors[0].removed, true);
});

test('open requires one FFE1 characteristic with both notify and write properties', async () => {
  const missing = fake();
  missing.chars.length = 0;
  await assert.rejects(missing.transport.open(), /FFE1/);
  const notNotifiable = fake();
  notNotifiable.characteristic.isNotifiable = false;
  await assert.rejects(notNotifiable.transport.open(), /FFE1/);
  const notWritable = fake();
  notWritable.characteristic.isWritableWithResponse = false;
  notWritable.characteristic.isWritableWithoutResponse = false;
  await assert.rejects(notWritable.transport.open(), /FFE1/);
  const split = fake();
  split.chars.splice(
    0,
    1,
    {
      uuid: GATT.write,
      isNotifiable: true,
      isWritableWithResponse: false,
      isWritableWithoutResponse: false,
    },
    {
      uuid: GATT.write,
      isNotifiable: false,
      isWritableWithResponse: true,
      isWritableWithoutResponse: true,
    },
  );
  await assert.rejects(split.transport.open(), /FFE1/);
});

test('write mode auto falls back to withoutResponse and explicit modes validate support', async () => {
  const fallback = fake();
  fallback.characteristic.isWritableWithResponse = false;
  await fallback.transport.open();
  fallback.transport.subscribe(
    () => {},
    () => {},
  );
  await fallback.transport.write(Uint8Array.of(0x52));
  assert.equal(fallback.state.writes[0].mode, 'withoutResponse');
  await fallback.transport.close();

  const unsupported = new PlxTransport(fallback.manager, 'scale', DEFAULT_MODEL, {
    notificationGraceMs: 0,
    writeMode: 'withResponse',
  });
  await assert.rejects(unsupported.open(), /unsupported/);
  const unsupportedNoResponse = fake();
  unsupportedNoResponse.characteristic.isWritableWithoutResponse = false;
  const explicitNoResponse = new PlxTransport(
    unsupportedNoResponse.manager,
    'scale',
    DEFAULT_MODEL,
    {
      notificationGraceMs: 0,
      writeMode: 'withoutResponse',
    },
  );
  await assert.rejects(explicitNoResponse.open(), /unsupported/);
  const explicit = fake({ notificationGraceMs: 0, writeMode: 'withoutResponse' });
  await explicit.transport.open();
  explicit.transport.subscribe(
    () => {},
    () => {},
  );
  await explicit.transport.write(Uint8Array.of(0x32));
  assert.equal(explicit.state.writes[0].mode, 'withoutResponse');
  await explicit.transport.close();
});

test('constructor option validation, overloads and snapshot', async () => {
  const f = fake();
  assert.throws(() => new PlxTransport(f.manager, ''), TypeError);
  assert.throws(() => new PlxTransport(f.manager, 'scale', { connectionTimeoutMs: 0 }), RangeError);
  assert.throws(
    () => new PlxTransport(f.manager, 'scale', { notificationGraceMs: -1 }),
    RangeError,
  );
  assert.throws(
    () => new PlxTransport(f.manager, 'scale', { connectionTimeoutMs: Number.NaN }),
    RangeError,
  );
  assert.throws(
    () => new PlxTransport(f.manager, 'scale', { notificationGraceMs: Number.NaN }),
    RangeError,
  );
  assert.throws(
    () =>
      new PlxTransport(f.manager, 'scale', {
        writeMode: 'invalid' as PlxOptions['writeMode'],
      }),
    TypeError,
  );
  const options: PlxOptions = { notificationGraceMs: 0 };
  const transport = new PlxTransport(f.manager, 'scale', options);
  options.writeMode = 'invalid' as PlxOptions['writeMode'];
  assert.equal(transport.model, DEFAULT_MODEL);
  await transport.open();
  await transport.close();
  for (const model of MODEL_IDS) {
    const modelFake = fake({ notificationGraceMs: 0 }, model);
    assert.equal(modelFake.transport.model, model);
    await modelFake.transport.open();
    modelFake.transport.subscribe(
      () => {},
      () => {},
    );
    await modelFake.transport.write(Uint8Array.of(0x54));
    assert.equal(modelFake.state.writes[0].service, GATT.service);
    assert.equal(modelFake.state.writes[0].char, GATT.write);
    assert.equal(modelFake.state.monitors[0].char, GATT.notify);
    await modelFake.transport.close();
  }
});

test('only one subscription, stale callbacks ignored and setup errors retained', async () => {
  const f = fake();
  await f.transport.open();
  let count = 0;
  const unsubscribe = f.transport.subscribe(
    () => {
      count++;
    },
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

test('ATT payload limits, payload snapshots and native disconnect errors block writes', async () => {
  const f = fake();
  await f.transport.open();
  f.transport.subscribe(
    () => {},
    () => {},
  );
  await assert.rejects(f.transport.write(new Uint8Array(21)), /ATT payload/);
  assert.equal(f.state.writes.length, 0);
  await assert.rejects(f.transport.write(new Uint8Array(0)), /ATT payload/);
  f.device.mtu = 50;
  await f.transport.write(new Uint8Array(21));
  assert.equal(f.state.writes.length, 1);
  await f.transport.close();

  const slow = fake({ notificationGraceMs: 10 });
  await slow.transport.open();
  slow.transport.subscribe(
    () => {},
    () => {},
  );
  const data = Uint8Array.of(1);
  const writing = slow.transport.write(data);
  data[0] = 9;
  await writing;
  assert.deepEqual([...fromBase64(slow.state.writes[0].value)], [1]);
  slow.state.disconnect?.(new Error('radio lost'));
  await assert.rejects(slow.transport.write(data), /radio lost/);
  await slow.transport.close();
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
  old?.(new Error('stale'));
  await f.transport.write(Uint8Array.of(1));
  await f.transport.close();
});

test('shared manager close only targets its own device ID', async () => {
  const f = fake();
  const first = new PlxTransport(f.manager, 'scale-A', DEFAULT_MODEL, {
    notificationGraceMs: 0,
  });
  const second = new PlxTransport(f.manager, 'scale-B', DEFAULT_MODEL, {
    notificationGraceMs: 0,
  });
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

test('scanFelicita filters by FELICITA name and never by FFE0 service alone', async () => {
  const f = fake();
  const seen: { name?: string | null }[] = [];
  const errors: Error[] = [];
  const stop = scanFelicita(
    f.manager,
    (result) => {
      seen.push(result.device as unknown as { name?: string | null });
      assert.deepEqual(result.hint, {
        models: ['FELICITA_ARC', 'FELICITA_PARALLEL', 'FELICITA_INCLINE'],
        source: 'name',
        confirmed: false,
      });
    },
    (error) => errors.push(error),
    100,
  );
  f.state.scan?.(null, { name: 'FELICITA', serviceUUIDs: ['ffe0', 'fee0'] });
  f.state.scan?.(null, { name: 'felicita arc', serviceUUIDs: [] });
  f.state.scan?.(null, { name: null, localName: 'FELICITA', serviceUUIDs: null });
  f.state.scan?.(null, { name: 'other scale', serviceUUIDs: ['ffe0', 'fee0'] });
  f.state.scan?.(null, { name: null, localName: null, serviceUUIDs: ['ffe0'] });
  assert.equal(seen.length, 3);
  stop();
  stop();
  await turn();
  assert.equal(f.state.stops, 1);
  f.state.scan?.(null, { name: 'FELICITA', serviceUUIDs: ['ffe0'] });
  assert.equal(seen.length, 3);
  const stop2 = scanFelicita(
    f.manager,
    () => {},
    (error) => errors.push(error),
    100,
  );
  f.state.scan?.(new Error('scan failed'), null);
  await turn();
  assert.equal(errors.length, 1);
  stop2();
  assert.throws(
    () =>
      scanFelicita(
        f.manager,
        () => {},
        () => {},
        0,
      ),
    RangeError,
  );
  assert.throws(
    () =>
      scanFelicita(
        f.manager,
        () => {},
        () => {},
        Number.NaN,
      ),
    RangeError,
  );
});

test('identifyAdvertisement re-export matches name only and lists all compatible models', () => {
  assert.deepEqual(identifyAdvertisement('FELICITA')?.models, [
    'FELICITA_ARC',
    'FELICITA_PARALLEL',
    'FELICITA_INCLINE',
  ]);
  assert.deepEqual(identifyAdvertisement('scale-Felicita'), {
    models: ['FELICITA_ARC', 'FELICITA_PARALLEL', 'FELICITA_INCLINE'],
    source: 'name',
    confirmed: false,
  });
  assert.equal(identifyAdvertisement(null, ['ffe0', 'fee0']), undefined);
  assert.equal(identifyAdvertisement('Other'), undefined);
});
