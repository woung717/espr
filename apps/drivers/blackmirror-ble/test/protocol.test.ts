import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Measurement, Response } from '../src';
import {
  crc16,
  decodeFrame,
  decodeText,
  encodeFrame,
  encodeText,
  FrameDecoder,
  identifyManufacturer,
  parseLegacyMeasurement,
  parseResponse,
  profile,
} from '../src';
import { fromBase64, toBase64 } from '../src/base64';
import protocolVectors from './fixtures/protocol-vectors.json';

function kind<K extends Response['kind']>(response: Response, expected: K) {
  assert.equal(response.kind, expected);
  return response as Extract<Response, { kind: K }>;
}
function measurement(response: Response): Measurement {
  return kind(response, 'measurement');
}

function rx(command, payload, op = 2) {
  // Query builders intentionally reject payloads; build synthetic RX independently.
  const bytes = Uint8Array.from([
    0xa5,
    0x5a,
    op,
    command,
    payload.length >> 8,
    payload.length & 255,
    ...payload,
    0,
    0,
  ]);
  const crc = crc16(bytes.subarray(0, -2));
  bytes[bytes.length - 2] = crc >> 8;
  bytes[bytes.length - 1] = crc & 255;
  return bytes;
}
test('builder matches all APK analysis vectors and standard CRC check', () => {
  assert.equal(crc16(Buffer.from('123456789')), 0x4b37);
  for (const v of protocolVectors.vectors) {
    assert.equal(
      Buffer.from(
        encodeFrame(v.op as 2 | 3, v.command, Buffer.from(v.payload.replaceAll(' ', ''), 'hex')),
      ).toString('hex'),
      v.frame.replaceAll(' ', ''),
    );
  }
  assert.throws(() => encodeFrame(2, 5, Uint8Array.of(1)));
  assert.throws(() => encodeFrame(3, 256));
  assert.throws(() => encodeFrame(3, 5, new Uint8Array(1025)));
});
test('all 2025 advertised models, protocol versions and unknown identities', () => {
  for (const [code, model] of [
    [1, 'DOT'],
    [2, 'BASIC3'],
    [3, 'ESPRO'],
  ] as const) {
    for (const broadcast of [1, 2]) {
      assert.deepEqual(identifyManufacturer(Uint8Array.of(broadcast, code, 8)), {
        model,
        source: 'manufacturer',
        confirmed: true,
        protocolVersion: 8,
        broadcastType: broadcast,
      });
    }
  }
  for (const bytes of [[], [1], [0, 1], [1, 9]]) {
    assert.equal(identifyManufacturer(Uint8Array.from(bytes)), undefined);
  }
  // @ts-expect-error asserting the runtime guard for a prototype key
  assert.throws(() => profile('constructor'));
  assert.equal(Object.isFrozen(profile('ESPRO')), true);
});
test('stream decoder handles every split boundary and multiple frames', () => {
  const frame = rx(1, [0, 0, 1, 104, 0, 25, 0, 42, 0]);
  for (let split = 1; split < frame.length; split++) {
    const decoder = new FrameDecoder();
    assert.equal(decoder.push(frame.slice(0, split)).length, 0);
    assert.equal(decoder.push(frame.slice(split)).length, 1);
  }
  const decoder = new FrameDecoder();
  assert.equal(decoder.push(Uint8Array.from([99, 0xa5, ...frame, ...frame])).length, 2);
});
test('strict CRC corruption, oversized and expired fragments recover', () => {
  let time = 0;
  const errors = [];
  const decoder = new FrameDecoder(
    (error) => errors.push(error),
    () => time,
  );
  const frame = rx(2, [1]);
  const bad = frame.slice();
  bad[bad.length - 1] ^= 1;
  assert.equal(
    decoder.push(Uint8Array.from([...bad, 0xa5, 0x5a, 2, 1, 255, 255, ...frame])).length,
    1,
  );
  assert.equal(errors.length, 2);
  decoder.push(frame.slice(0, 5));
  time = 5001;
  assert.equal(decoder.push(frame).length, 1);
  assert.equal(errors.length, 3);
  assert.throws(() => decodeFrame(frame.slice(0, -1)));
});
test('CRC policy mirrors the original app: DOT skip, BASIC3/ESPRO report, default strict', () => {
  const frame = rx(19, [...encodeText('TES017')]);
  const bad = frame.slice();
  bad[bad.length - 1] ^= 1;
  const skip = new FrameDecoder(
    () => {},
    () => 0,
    'skip',
  );
  assert.equal(skip.push(Uint8Array.from(bad)).length, 1);
  const reportErrors = [];
  const report = new FrameDecoder(
    (error) => reportErrors.push(error),
    () => 0,
    'report',
  );
  assert.equal(report.push(Uint8Array.from(bad)).length, 1);
  assert.equal(reportErrors.length, 1);
  const strictErrors = [];
  const strict = new FrameDecoder(
    (error) => strictErrors.push(error),
    () => 0,
  );
  assert.equal(strict.push(Uint8Array.from(bad)).length, 0);
  assert.equal(strictErrors.length, 1);
  assert.throws(() => decodeFrame(bad, 'strict'));
  assert.doesNotThrow(() => decodeFrame(bad, 'skip'));
});
test('signed weights, flow, seconds, unknown units and oz conversion divisor', () => {
  const bytes = Buffer.alloc(9);
  bytes.writeInt32BE(-123);
  bytes.writeInt16BE(-45, 4);
  bytes.writeUInt16BE(42, 6);
  bytes[8] = 1;
  const frame = decodeFrame(rx(1, bytes));
  assert.equal(measurement(parseResponse(frame, null)).weight, null);
  assert.equal(measurement(parseResponse(frame, null)).flowRaw, -45);
  const g = measurement(parseResponse(frame, 'g'));
  assert.equal(g.weight, -12.3);
  assert.equal(g.flow, -4.5);
  assert.equal(g.timerSeconds, 42);
  assert.equal(g.overloadRaw, 1);
  assert.equal(measurement(parseResponse(frame, 'oz')).weight, -1.23);
  for (let length = 0; length < 8; length++) {
    assert.throws(() => parseResponse(decodeFrame(rx(1, bytes.subarray(0, length))), 'g'));
  }
});
test('known response types and validation preserve unknown payloads', () => {
  const cases: [number, number[], Response['kind']][] = [
    [2, [3], 'timer'],
    [3, [0, 150], 'ratio'],
    [4, [1, 0, 0, 0, 0], 'powderControl'],
    [5, [3, 87], 'battery'],
    [6, [1], 'unit'],
    [7, [0], 'sound'],
    [8, [3, 5], 'mode'],
    [9, [2, 0, 42], 'saturation'],
    [12, [...encodeText('저울')], 'name'],
    [13, [1], 'tare'],
    [16, [49], 'firmware'],
    [18, [65], 'serial'],
    [19, [...encodeText('TES015\0')], 'model'],
    [22, [0, 30, 0, 60], 'standby'],
    [23, [5, 4], 'sensitivity'],
    [24, [10], 'precision'],
    [37, [70], 'brightness'],
  ];
  for (const [code, payload, kind] of cases) {
    assert.equal(parseResponse(decodeFrame(rx(code, payload)), 'g').kind, kind);
  }
  assert.deepEqual(parseResponse(decodeFrame(rx(5, [3, 87])), null), {
    kind: 'battery',
    level: 3,
    percent: 87,
  });
  assert.equal(
    kind(parseResponse(decodeFrame(rx(19, [...encodeText('TES015\0')])), null), 'model').model,
    'ESPRO',
  );
  assert.equal(kind(parseResponse(decodeFrame(rx(6, [9])), null), 'unit').unit, null);
  assert.equal(parseResponse(decodeFrame(rx(0x99, [1, 2])), null).kind, 'unknown');
  assert.equal(
    measurement(parseResponse(decodeFrame(rx(1, [0, 0, 0, 10, 0, 1, 0, 1], 1)), 'g')).weight,
    1,
  );
  assert.throws(() => parseResponse(decodeFrame(rx(8, [9, 9])), null));
  assert.throws(() => parseResponse(decodeFrame(rx(9, [1, 3, 0])), null));
  assert.throws(() => parseResponse(decodeFrame(rx(37, [101])), null));
  assert.equal(kind(parseResponse(decodeFrame(rx(2, [1], 3)), null), 'ack').accepted, true);
  assert.equal(kind(parseResponse(decodeFrame(rx(2, [0], 3)), null), 'ack').accepted, false);
});
test('legacy single/dual signed LE, clamped upper sensor and short packets', () => {
  const bytes = Buffer.alloc(9);
  bytes[0] = 16;
  bytes.writeInt32LE(2500, 1);
  bytes.writeInt32LE(1500, 5);
  const m = parseLegacyMeasurement(bytes);
  assert.equal(m.weight, 250);
  assert.equal(m.downGrams, 150);
  assert.equal(m.upGrams, 100);
  bytes.writeInt32LE(-10, 1);
  assert.equal(parseLegacyMeasurement(bytes).upGrams, 0);
  bytes[0] = 0;
  assert.equal(parseLegacyMeasurement(bytes.subarray(0, 5)).downGrams, -1);
  for (let length = 0; length < 9; length++) {
    const short = Buffer.alloc(length);
    short[0] = 16;
    assert.throws(() => parseLegacyMeasurement(short));
  }
});
test('UTF8/Base64 work without Node-specific runtime APIs', () => {
  for (const text of ['저울 ☕️', 'abc', '', 'é']) {
    assert.equal(decodeText(encodeText(text)), text);
  }
  assert.throws(() => encodeText('\ud800'));
  assert.throws(() => decodeText(Uint8Array.of(255)));
  for (let size = 0; size < 50; size++) {
    const bytes = Uint8Array.from({ length: size }, (_, i) => (i * 31) % 256);
    assert.deepEqual(fromBase64(toBase64(bytes)), bytes);
  }
  assert.throws(() => fromBase64('!!!!'));
});
module.exports = { rx };
