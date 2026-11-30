import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BleError, BleManager, Characteristic, Device } from 'react-native-ble-plx';
import { GATT } from '../src';
import { toBase64 } from '../src/base64';
import { PlxTransport, scanHappyGo } from '../src/ble-plx';

function nativeFixture(withResponse = true) {
  const calls: unknown[][] = [];
  let monitor:
    | ((error: BleError | null, characteristic: Characteristic | null) => void)
    | undefined;
  let disconnected: ((error: BleError | null, device: Device | null) => void) | undefined;
  const device = {
    id: 'id',
    mtu: 23,
    discoverAllServicesAndCharacteristics: async () => device,
    characteristicsForService: async () => [
      { uuid: GATT.write, isWritableWithResponse: withResponse, isWritableWithoutResponse: true },
      { uuid: GATT.notify, isNotifiable: true },
    ],
    monitorCharacteristicForService: (s: string, c: string, fn: typeof monitor) => {
      calls.push(['monitor', s, c]);
      monitor = fn;
      return { remove: () => calls.push(['unmonitor']) };
    },
    writeCharacteristicWithResponseForService: async (...args: unknown[]) => {
      calls.push(['withResponse', ...args]);
    },
    writeCharacteristicWithoutResponseForService: async (...args: unknown[]) => {
      calls.push(['withoutResponse', ...args]);
    },
  } as unknown as Device;
  const manager = {
    connectToDevice: async () => device,
    onDeviceDisconnected: (
      _id: string,
      fn: (error: BleError | null, device: Device | null) => void,
    ) => {
      disconnected = fn;
      return { remove: () => calls.push(['removeDisconnect']) };
    },
    cancelDeviceConnection: async () => {
      calls.push(['disconnect']);
    },
  } as unknown as BleManager;
  return {
    manager,
    device,
    calls,
    notify: (value: string) => monitor?.(null, { value } as Characteristic),
    drop: () => disconnected?.(null, null),
  };
}
test('PLX adapter uses verified UUIDs, base64 and characteristic supported write mode', async () => {
  for (const response of [true, false]) {
    const f = nativeFixture(response),
      t = new PlxTransport(f.manager, 'id', { notificationGraceMs: 0 });
    await t.open();
    const received = [];
    const errors = [];
    const off = t.subscribe(
      (data) => received.push([...data]),
      (e) => errors.push(e),
    );
    f.notify(toBase64(Uint8Array.from([0x7e, 0, 5, 0x83, 0])));
    assert.deepEqual(received, [[0x7e, 0, 5, 0x83, 0]]);
    await t.write(Uint8Array.from([0x7f, 0, 5, 0x84, 0]));
    assert.deepEqual(f.calls[0], ['monitor', GATT.service, GATT.notify]);
    assert.deepEqual(f.calls[1], [
      response ? 'withResponse' : 'withoutResponse',
      GATT.service,
      GATT.write,
      'fwAFhAA=',
    ]);
    f.drop();
    assert.equal(errors.length, 1);
    off();
    await t.close();
  }
});
test('PLX rejects missing/unsupported characteristics and excessive normal frame sizes', async () => {
  const f = nativeFixture(false);
  await assert.rejects(
    new PlxTransport(f.manager, 'id', { writeMode: 'withResponse' }).open(),
    /unsupported/,
  );
  const g = nativeFixture();
  g.device.characteristicsForService = async () => [];
  await assert.rejects(new PlxTransport(g.manager, 'id').open(), /unavailable/);
  const h = nativeFixture(),
    t = new PlxTransport(h.manager, 'id', { notificationGraceMs: 0 });
  await t.open();
  const off = t.subscribe(
    () => {},
    () => {},
  );
  await assert.rejects(t.write(new Uint8Array(21)), RangeError);
  off();
  await t.close();
});
test('PLX handles disconnect before subscriber registration', async () => {
  const f = nativeFixture(),
    t = new PlxTransport(f.manager, 'id');
  await t.open();
  f.drop();
  assert.throws(
    () =>
      t.subscribe(
        () => {},
        () => {},
      ),
    /disconnected/,
  );
  await t.close();
});
test('close during native connect cancels and releases the late connection', async () => {
  const f = nativeFixture();
  let finish: (device: Device) => void = () => {};
  f.manager.connectToDevice = () =>
    new Promise<Device>((resolve) => {
      finish = resolve;
    });
  const t = new PlxTransport(f.manager, 'id');
  const opening = t.open();
  await t.close();
  finish(f.device);
  await assert.rejects(opening, /cancelled|ended/);
  assert.equal(f.calls.filter(([name]) => name === 'disconnect').length, 1);
});
test('removed subscription callbacks cannot affect a replacement subscription', async () => {
  const f = nativeFixture();
  const callbacks: ((error: BleError | null, characteristic: Characteristic | null) => void)[] = [];
  f.device.monitorCharacteristicForService = (_s, _c, callback) => {
    callbacks.push(callback);
    return { remove() {} };
  };
  const t = new PlxTransport(f.manager, 'id', { notificationGraceMs: 0 });
  await t.open();
  const received = [],
    errors = [];
  const off = t.subscribe(
    () => assert.fail('stale notification'),
    (e) => errors.push(e),
  );
  off();
  t.subscribe(
    (data) => received.push([...data]),
    (e) => errors.push(e),
  );
  callbacks[0](null, { value: 'AQ==' } as Characteristic);
  callbacks[0](new Error('old monitor failure') as unknown as BleError, null);
  off();
  callbacks[1](null, { value: 'Ag==' } as Characteristic);
  await t.write(Uint8Array.of(3));
  assert.deepEqual(received, [[2]]);
  assert.deepEqual(errors, []);
  await t.close();
});
test('monitor failure blocks writes even when it occurs during subscription setup', async () => {
  const f = nativeFixture();
  f.device.monitorCharacteristicForService = (_s, _c, callback) => {
    callback(new Error('CCCD failed') as unknown as BleError, null);
    return { remove() {} };
  };
  const t = new PlxTransport(f.manager, 'id', { notificationGraceMs: 0 });
  await t.open();
  const errors = [];
  t.subscribe(
    () => {},
    (e) => errors.push(e),
  );
  await assert.rejects(t.write(Uint8Array.of(3)), /CCCD failed/);
  assert.equal(errors.length, 1);
  assert.equal(f.calls.filter(([name]) => name === 'withResponse').length, 0);
  await t.close();
});
test('scan filters names, labels bootloader, cancellation suppresses later callbacks', async () => {
  let callback: ((error: BleError | null, device: Device | null) => void) | undefined,
    stops = 0;
  const found: Parameters<Parameters<typeof scanHappyGo>[1]>[0][] = [],
    errors: Error[] = [];
  const manager = {
    startDeviceScan: async (
      _a: unknown,
      _b: unknown,
      c: (error: BleError | null, device: Device | null) => void,
    ) => {
      callback = c;
    },
    stopDeviceScan: async () => {
      stops++;
    },
  } as unknown as BleManager;
  const stop = scanHappyGo(
    manager,
    (x) => found.push(x),
    (e) => errors.push(e),
  );
  callback?.(null, { name: 'Hi-t-12345' } as unknown as Device);
  callback?.(null, { name: 'BL_PCM03' } as unknown as Device);
  callback?.(null, { name: 'other' } as unknown as Device);
  assert.equal(found.length, 2);
  assert.equal(found[1].hint.family, 'bootloader');
  stop();
  stop();
  callback?.(null, { name: 'Hi-t-1-late' } as unknown as Device);
  assert.equal(stops, 1);
  assert.equal(found.length, 2);
  assert.equal(errors.length, 0);
});
