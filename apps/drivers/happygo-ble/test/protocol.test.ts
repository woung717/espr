import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Appointment, Fragment } from '../src';
import * as d from '../src';
import { fromBase64, toBase64 } from '../src/base64';

const arr = (x: Iterable<number>) => [...x];
const rx = (code: number, payload: ArrayLike<number> = [], fragment: Fragment = 0) =>
  d.encodeFrame(code, payload, 0x7e, fragment);

test('independent known frame vectors and PCM commands', () => {
  assert.equal(d.hex(d.encodeFrame(8)), '7f 00 05 8c 08');
  assert.equal(d.hex(d.encodeFrame(0)), '7f 00 05 84 00');
  assert.equal(d.hex(d.encodeFrame(2, [60])), '7f 00 06 c3 02 3c');
  assert.equal(d.commands.temperature(140).code, 0x16);
  assert.deepEqual(arr(d.commands.work(true, 'hotExtraction').payload), [1, 1]);
  assert.deepEqual(arr(d.commands.work(false, 'onlyExtraction').payload), [2, 0]);
  assert.deepEqual(arr(d.commands.work(true, 'hotWater').payload), [0, 1]);
  assert.deepEqual(arr(d.commands.work(false, 'hotExtraction').payload), [1, 0]);
  assert.deepEqual(arr(d.commands.work(false, 'hotWater').payload), [0, 0]);
  // Runtime guard: untyped JS callers may omit the required mode.
  // @ts-expect-error asserting the JS boundary rejects a missing mode
  assert.throws(() => d.commands.work(true));
  assert.equal(d.temperatureToWire(60, 'celsius'), 140);
  assert.equal(d.temperatureFromWire(140, 'celsius'), 60);
  assert.equal(d.temperatureFromWire(140, 'fahrenheit'), 140);
  assert.equal(d.temperatureDisplay(93, 'fahrenheit'), 199.4);
  assert.throws(() => d.temperatureToWire(NaN, 'celsius'));
  assert.throws(() => d.temperatureFromWire(NaN, 'celsius'));
  assert.throws(() => d.encodeFrame(2, [256]));
});

test('clock field order, 2020 epoch and Dart Monday=1 Sunday=7', () => {
  assert.deepEqual(
    arr(d.commands.setTime(new Date('2026-11-09T13:24:56Z'), 'utc').payload),
    [1, 11, 9, 6, 13, 24, 56],
  );
  assert.deepEqual(
    arr(d.commands.setTime(new Date('2026-11-08T00:00:00Z'), 'utc').payload),
    [7, 11, 8, 6, 0, 0, 0],
  );
  assert.throws(() => d.commands.setTime(new Date('2019-01-01Z')));
});

test('appointment wire payload and firmware work parameter variants', () => {
  const a: Appointment = {
    mode: 'onlyExtraction',
    hour: 23,
    minute: 59,
    tip: 'alarm',
    beepIndex: 3,
    enabled: true,
  };
  assert.deepEqual(arr(d.commands.setAppointment(a).payload), [2, 23, 59, 1, 3, 1]);
  // Untyped JS callers may still pass the wire index.
  assert.deepEqual(
    arr(d.commands.setAppointment({ ...a, mode: 1 } as unknown as Appointment).payload),
    [1, 23, 59, 1, 3, 1],
  );
  assert.equal(d.pcmModeFromIndex(0), 'hotExtraction');
  assert.throws(() => d.pcmModeFromIndex(3));
  assert.throws(() => d.commands.setAppointment({ ...a, hour: 24 }));
  assert.deepEqual(
    arr(d.commands.setWorkParameters({ pressure: 1, soaking: 2, standstill: 3 }, false).payload),
    [1, 2, 3],
  );
  assert.deepEqual(
    arr(
      d.commands.setWorkParameters({ pressure: 1, soaking: 2, standstill: 3, extraction: 60 }, true)
        .payload,
    ),
    [1, 2, 3, 60],
  );
  assert.throws(() =>
    d.commands.setWorkParameters({ pressure: 1, soaking: 2, standstill: 3 }, true),
  );
});

test('notification splitting at every offset, combined frames and junk prefix', () => {
  const wire = rx(8, [0, 1, 65, 1, 66, 0]);
  for (let cut = 1; cut < wire.length; cut++) {
    const dec = new d.FrameDecoder();
    assert.equal(dec.push(wire.slice(0, cut)).length, 0);
    assert.deepEqual(arr(dec.push(wire.slice(cut))[0].payload), [0, 1, 65, 1, 66, 0]);
  }
  const dec = new d.FrameDecoder();
  assert.equal(dec.push(Uint8Array.from([0, 17, ...wire, ...rx(9, [4])])).length, 2);
});

test('length and checksum corruption rejected with recovery, reset clears partial', () => {
  const errors = [],
    dec = new d.FrameDecoder((x) => errors.push(x));
  const broken = rx(9, [4]);
  broken[3] ^= 1;
  const frames = dec.push(Uint8Array.from([0x7e, 0, 0, 0, 0, ...broken, ...rx(9, [8])]));
  assert.equal(frames.length, 1);
  assert.equal(frames[0].payload[0], 8);
  assert.equal(errors.length, 2);
  dec.push(rx(9, [3]).slice(0, 3));
  dec.reset();
  assert.equal(dec.push(rx(9, [7]))[0].payload[0], 7);
});

test('large frames, high-length bits and checksum includes actual fragmentation byte', () => {
  const payload = Uint8Array.from({ length: 700 }, (_, i) => i & 255);
  const wire = rx(6, payload, 1),
    dec = new d.FrameDecoder();
  const [frame] = dec.push(wire);
  assert.equal(frame.fragment, 1);
  assert.deepEqual(frame.payload, payload);
  assert.equal(frame.raw[1], 0x42);
  assert.throws(() => d.encodeFrame(6, new Uint8Array(4092)));
});

test('protocol fragments kept separate per command, orphan/expiry/overflow rejected', () => {
  const dec = new d.FrameDecoder(),
    asm = new d.MessageAssembler(6, 100);
  const push = (c, p, f, t = 0) => asm.push(dec.push(rx(c, p, f))[0], t);
  assert.equal(push(8, [1, 2], 1), undefined);
  assert.equal(push(6, [9], 1), undefined);
  assert.equal(push(8, [3], 2), undefined);
  assert.deepEqual(arr(push(8, [4], 3).payload), [1, 2, 3, 4]);
  assert.deepEqual(arr(push(6, [8], 3).payload), [9, 8]);
  assert.throws(() => push(8, [1], 3));
  push(8, [1], 1);
  assert.throws(() => push(8, [2], 3, 101));
  push(8, [1, 2, 3, 4], 1);
  assert.throws(() => push(8, [1, 2, 3], 3));
});

test('PCM running and stopped state helpers are exhaustive', () => {
  assert.equal(d.modeForStateCode(1), 'hotExtraction');
  assert.equal(d.modeForStateCode(5), 'hotWater');
  assert.equal(d.modeForStateCode(3), 'onlyExtraction');
  for (const code of [0, 2, 4, 6]) {
    assert.equal(d.modeForStateCode(code), undefined);
    assert.equal(d.isStoppedState(code), true);
  }
  assert.equal(d.isStoppedState(null), false);
});

test('all known model profiles and no suffix-based exact model guess', () => {
  assert.equal(d.MODEL_IDS.length, 5);
  for (const id of d.MODEL_IDS) {
    assert.equal(d.profile(id).family, 'pcm');
  }
  assert.equal(d.identifyAdvertisement('Hi-t-1234').model, undefined);
  assert.equal(d.identifyAdvertisement('BL_PCM03').family, 'bootloader');
  assert.equal(d.identifyAdvertisement('Unrelated'), undefined);
  assert.equal(d.identifyProject('PCM03SMAX'), 'PCM03SMAX');
  assert.equal(d.identifyProject('PCM03SMAXP'), 'PCM03SMAXP');
  // @ts-expect-error asserting the runtime guard for an unknown model id
  assert.throws(() => d.profile('UNKNOWN'));
});

test('base64 vectors compared against independent Node implementation', () => {
  for (let n = 0; n < 257; n++) {
    const input = Uint8Array.from({ length: n }, (_, i) => (i * 61 + n) & 255);
    const expected = Buffer.from(input).toString('base64');
    assert.equal(toBase64(input), expected);
    assert.deepEqual(fromBase64(expected), input);
  }
  assert.throws(() => fromBase64('!bad!'));
  assert.throws(() => fromBase64('A'));
});

test('response PCM status offsets, enums and battery boundaries', () => {
  const pcm = d.parseStatus('pcm', Uint8Array.from([0, 50, 0xc0, 60, 1, 0]));
  assert.equal(pcm.state, 'hotExtractioning');
  assert.equal(pcm.temperature.value, 60);
  assert.equal(pcm.full, true);
  assert.equal(pcm.batteryValue, 50);
  assert.equal(pcm.batteryPercent, 100);
  assert.equal(d.parseStatus('pcm', Uint8Array.from([0, 85, 0x80, 60, 0, 0])).batteryPercent, 85);
  assert.equal(d.parseStatus('pcm', Uint8Array.from([0, 85, 0x40, 60, 0, 0])).batteryPercent, 100);
  assert.equal(pcm.batteryLevel, 4);
  assert.equal(d.parseStatus('pcm', Uint8Array.from([0, 50, 0, 60, 0, 0])).batteryLevel, 2);
  assert.equal(d.parseStatus('pcm', Uint8Array.from([0, 51, 0, 60, 0, 0])).batteryLevel, 3);
  assert.throws(() => d.parseStatus('pcm', new Uint8Array(5)));
  assert.equal(d.parseStatus('pcm', Uint8Array.from([0, 1, 0, 0, 99, 0])).state, 'unknown(99)');
});

test('settings readback min/max, legacy and extended fields', () => {
  const value = d.parseWorkParameters(Uint8Array.from([1, 2, 0, 10, 3, 0, 10, 60, 30, 180, 0, 2]));
  assert.deepEqual(value.soaking, { min: 0, max: 10, value: 2 });
  assert.deepEqual(value.extraction, { min: 30, max: 180, value: 60 });
  assert.equal(d.parseWorkParameters(Uint8Array.from([1, 2, 0, 10, 3, 0, 10])).extended, false);
  assert.throws(() => d.parseWorkParameters(Uint8Array.from([1, 2, 11, 10, 3, 0, 10])));
});

test('device-info length-prefixed fields and legacy PCM model markers', () => {
  const info = d.parseDeviceInformation(
    'pcm',
    Uint8Array.from([0, 1, 65, 1, 66, 9, ...Buffer.from('PCM03SMAX'), 3]),
  );
  assert.equal(info.model, 'PCM03SMAX');
  assert.equal(info.hardwareVersion, 'A');
  assert.equal(info.firmwareVersion, 'B');
  assert.equal(info.productType, 3);
  assert.equal(d.parseDeviceInformation('pcm', Uint8Array.from([0, 0, 0, 0])).model, 'PCM03');
  assert.equal(d.parseDeviceInformation('pcm', Uint8Array.from([0, 0, 0, 1, 88])).model, 'PCM03S');
  assert.throws(() => d.parseDeviceInformation('pcm', Uint8Array.from([0, 20, 1])));
});
