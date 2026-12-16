import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  batteryPercent,
  COMMANDS,
  type CommandLetter,
  type CommandName,
  DEFAULT_MODEL,
  decodeFrame,
  decodeMeasurement,
  encodeCommand,
  GATT,
  GATT_FELICITA,
  gattForModel,
  identifyAdvertisement,
  isModelId,
  MODEL_IDS,
  MODELS,
  normalizeUuid,
  ProtocolError,
  parseResponse,
  profile,
  SCALE_MODEL_IDS,
} from '../src';
import { fromBase64, toBase64 } from '../src/base64';

interface FrameOptions {
  sign?: string | number;
  digits?: string;
  unit?: string | [number, number];
  battery?: number;
  unknown?: number[];
  tail?: number[];
  header?: [number, number];
}
function frame(options: FrameOptions = {}): Uint8Array {
  const signByte =
    typeof options.sign === 'number' ? options.sign : (options.sign ?? '+').charCodeAt(0);
  const digits = options.digits ?? '000000';
  assert.equal(digits.length, 6);
  const unitBytes = Array.isArray(options.unit)
    ? options.unit
    : [(options.unit ?? ' g').charCodeAt(0), (options.unit ?? ' g').charCodeAt(1)];
  const header = options.header ?? [1, 2];
  return Uint8Array.from([
    header[0],
    header[1],
    signByte,
    ...Array.from(digits, (char) => char.charCodeAt(0)),
    unitBytes[0],
    unitBytes[1],
    ...(options.unknown ?? [0, 0, 0, 0]),
    options.battery ?? 137,
    ...(options.tail ?? [13, 10]),
  ]);
}
function protocolError(fn: () => unknown, reason: string): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof ProtocolError);
    assert.equal(error.reason, reason);
    return true;
  });
}
const BEANCONQUEROR_SAMPLE = Uint8Array.from([
  1, 2, 43, 48, 48, 48, 48, 48, 48, 32, 103, 83, 79, 48, 34, 137, 13, 10,
]);

test('Beanconqueror readme sample decodes as +0.00 g and 28% battery', () => {
  const measurement = decodeMeasurement(BEANCONQUEROR_SAMPLE);
  assert.equal(measurement.kind, 'measurement');
  assert.equal(measurement.sign, '+');
  assert.equal(measurement.signByte, 0x2b);
  assert.equal(measurement.digits, '000000');
  assert.equal(measurement.rawValue, 0);
  assert.equal(measurement.unit, 'g');
  assert.equal(measurement.weight, 0);
  assert.equal(measurement.weightGrams, 0);
  assert.equal(measurement.batteryRaw, 137);
  assert.equal(measurement.batteryPercent, 28);
  assert.deepEqual([...measurement.unknownBytes], [83, 79, 48, 34]);
  assert.deepEqual([...measurement.tailBytes], [13, 10]);
  assert.equal(measurement.timerSeconds, null);
  assert.deepEqual([...measurement.frame], [...BEANCONQUEROR_SAMPLE]);
  assert.notEqual(measurement.frame, BEANCONQUEROR_SAMPLE);
  assert.deepEqual(decodeFrame(BEANCONQUEROR_SAMPLE), measurement);
  assert.deepEqual(parseResponse(BEANCONQUEROR_SAMPLE), measurement);
});

test('1010.10 g uses six digits with two implied decimals', () => {
  const measurement = decodeMeasurement(frame({ digits: '101010', unit: ' g' }));
  assert.equal(measurement.digits, '101010');
  assert.equal(measurement.rawValue, 101010);
  assert.equal(measurement.weight, 1010.1);
  assert.equal(measurement.weightGrams, 1010.1);
  // Input mutation after decoding cannot alter the preserved raw frame.
  const data = frame({ digits: '101010' });
  const decoded = decodeMeasurement(data);
  data[3] = 0x39;
  assert.equal(decoded.frame[3], 0x31);
});

test('positive and negative signs with zero normalization', () => {
  const positive = decodeMeasurement(frame({ sign: '+', digits: '012345' }));
  assert.equal(positive.weightGrams, 123.45);
  const negative = decodeMeasurement(frame({ sign: '-', digits: '012345' }));
  assert.equal(negative.sign, '-');
  assert.equal(negative.weight, -123.45);
  assert.equal(negative.weightGrams, -123.45);
  const negativeZero = decodeMeasurement(frame({ sign: '-', digits: '000000' }));
  assert.equal(negativeZero.weight, 0);
  assert.equal(negativeZero.weightGrams, 0);
  assert.equal(Object.is(negativeZero.weight, -0), false);
  assert.equal(Object.is(negativeZero.weightGrams, -0), false);
});

test('community positive sign bytes space and NUL are tolerated', () => {
  for (const signByte of [0x20, 0x00]) {
    const measurement = decodeMeasurement(frame({ sign: signByte, digits: '001250' }));
    assert.equal(measurement.sign, '+');
    assert.equal(measurement.signByte, signByte);
    assert.equal(measurement.weightGrams, 12.5);
  }
});

test('ounces use three implied decimals and normalize to grams', () => {
  const positive = decodeMeasurement(frame({ digits: '010000', unit: 'oz' }));
  assert.equal(positive.unit, 'oz');
  assert.equal(positive.rawValue, 10000);
  assert.equal(positive.weight, 10);
  assert.equal(positive.weightGrams, 10 * 28.349523125);
  const negative = decodeMeasurement(frame({ sign: '-', digits: '001234', unit: 'oz' }));
  assert.equal(negative.weight, -1.234);
  assert.equal(negative.weightGrams, -(1.234 * 28.349523125));
  const single = decodeMeasurement(frame({ digits: '000001', unit: 'oz' }));
  assert.equal(single.weight, 0.001);
  assert.equal(single.weightGrams, 0.001 * 28.349523125);
});

test('unit bytes are decoded case-insensitively and trimmed', () => {
  assert.equal(decodeMeasurement(frame({ unit: ' g' })).unit, 'g');
  assert.equal(decodeMeasurement(frame({ unit: 'oz' })).unit, 'oz');
  assert.equal(decodeMeasurement(frame({ unit: [0x67, 0x20] })).unit, 'g');
  assert.equal(decodeMeasurement(frame({ unit: [0x20, 0x47] })).unit, 'g');
  assert.equal(decodeMeasurement(frame({ unit: [0x4f, 0x5a] })).unit, 'oz');
  for (const unit of ['kg', 'lb', '  ', 'ml', ' o']) {
    protocolError(() => decodeMeasurement(frame({ unit })), 'unknownUnit');
  }
  protocolError(() => decodeMeasurement(frame({ unit: [0x00, 0x67] })), 'unknownUnit');
});

test('battery calibration clamps raw bounds and rounds linearly', () => {
  assert.equal(batteryPercent(129), 0);
  assert.equal(batteryPercent(158), 100);
  assert.equal(batteryPercent(137), 28);
  assert.equal(batteryPercent(143), 48);
  assert.equal(batteryPercent(144), 52);
  assert.equal(batteryPercent(0), 0);
  assert.equal(batteryPercent(128), 0);
  assert.equal(batteryPercent(159), 100);
  assert.equal(batteryPercent(255), 100);
  assert.throws(() => batteryPercent(Number.NaN), RangeError);
  const low = decodeMeasurement(frame({ battery: 10 }));
  assert.equal(low.batteryRaw, 10);
  assert.equal(low.batteryPercent, 0);
  const high = decodeMeasurement(frame({ battery: 250 }));
  assert.equal(high.batteryRaw, 250);
  assert.equal(high.batteryPercent, 100);
});

test('unknown bytes are preserved and never parsed as a timer; tail is not required', () => {
  const measurement = decodeMeasurement(
    frame({
      unknown: [48, 48, 49, 50],
      tail: [0xaa, 0x55],
    }),
  );
  assert.deepEqual([...measurement.unknownBytes], [48, 48, 49, 50]);
  assert.deepEqual([...measurement.tailBytes], [0xaa, 0x55]);
  assert.equal(measurement.timerSeconds, null);
});

test('malformed lengths, headers, signs, digits and units reject with ProtocolError', () => {
  for (const length of [0, 1, 17, 19, 36]) {
    protocolError(() => decodeMeasurement(new Uint8Array(length)), 'invalidLength');
  }
  protocolError(() => decodeMeasurement(frame({ header: [0, 2] })), 'invalidHeader');
  protocolError(() => decodeMeasurement(frame({ header: [1, 3] })), 'invalidHeader');
  for (const sign of [0x2a, 0x31, 0x2f, 0xff]) {
    protocolError(() => decodeMeasurement(frame({ sign })), 'invalidSign');
  }
  const base = frame();
  for (let offset = 0; offset < 6; offset++) {
    for (const bad of [0x2f, 0x3a, 0x20]) {
      const bytes = base.slice();
      bytes[3 + offset] = bad;
      protocolError(() => decodeMeasurement(bytes), 'invalidDigits');
    }
  }
  protocolError(() => decodeMeasurement(frame({ unit: [0x20, 0x78] })), 'unknownUnit');
  // @ts-expect-error runtime validation of non-Uint8Array input
  assert.throws(() => decodeMeasurement([1, 2]), TypeError);
});

test('command encoder emits exact single ASCII bytes', () => {
  const expected: Record<CommandName, number> = {
    tare: 0x54,
    startTimer: 0x52,
    pauseTimer: 0x53,
    resetTimer: 0x43,
    toggleTimer: 0x42,
    togglePrecision: 0x44,
    toggleUnit: 0x55,
    setWeightTimerMode: 0x32,
  };
  assert.deepEqual({ ...COMMANDS }, expected);
  for (const [name, byte] of Object.entries(expected)) {
    assert.deepEqual([...encodeCommand(name as CommandName)], [byte]);
    assert.deepEqual([...encodeCommand(byte)], [byte]);
  }
  const letters: [CommandLetter, number][] = [
    ['T', 0x54],
    ['R', 0x52],
    ['S', 0x53],
    ['C', 0x43],
    ['B', 0x42],
    ['D', 0x44],
    ['U', 0x55],
    ['2', 0x32],
  ];
  for (const [letter, byte] of letters) {
    assert.deepEqual([...encodeCommand(letter)], [byte]);
    assert.deepEqual([...encodeCommand(byte)], [byte]);
  }
  assert.throws(() => encodeCommand(0x80), RangeError);
  assert.throws(() => encodeCommand(-1), RangeError);
  assert.throws(() => encodeCommand(1.5), RangeError);
  assert.throws(() => encodeCommand('t' as CommandName), TypeError);
  assert.throws(() => encodeCommand('unknown' as CommandName), TypeError);
  assert.throws(() => encodeCommand('constructor' as CommandName), TypeError);
  assert.throws(() => encodeCommand(null as unknown as number), TypeError);
});

test('model profiles, aliases and GATT profile are immutable and validated', () => {
  assert.deepEqual(MODEL_IDS, ['FELICITA_ARC', 'FELICITA_PARALLEL', 'FELICITA_INCLINE']);
  assert.equal(SCALE_MODEL_IDS, MODEL_IDS);
  assert.equal(DEFAULT_MODEL, 'FELICITA_ARC');
  assert.equal(isModelId('FELICITA_ARC'), true);
  assert.equal(isModelId('FELICITA_PARALLEL'), true);
  assert.equal(isModelId('FELICITA_INCLINE'), true);
  assert.equal(isModelId('OTHER'), false);
  assert.equal(isModelId('constructor'), false);
  assert.equal(Object.isFrozen(MODELS), true);
  const displayNames = {
    FELICITA_ARC: 'Felicita Arc',
    FELICITA_PARALLEL: 'Felicita Parallel',
    FELICITA_INCLINE: 'Felicita Incline',
  } as const;
  for (const id of MODEL_IDS) {
    const model = profile(id);
    assert.equal(model.id, id);
    assert.equal(model.displayName, displayNames[id]);
    assert.equal(model.family, 'felicita');
    assert.equal(model.advertisedName, 'FELICITA');
    assert.equal(model.requiresBond, false);
    assert.equal(model.verification, 'reverse-engineered');
    assert.equal(model.timerVerified, false);
    assert.equal(model.flowVerified, false);
    assert.equal(
      model.evidence,
      id === 'FELICITA_ARC' ? 'primary-reverse-engineering' : 'community-protocol-compatible',
    );
    assert.ok(model.notes.length > 0);
    assert.equal(Object.isFrozen(model), true);
    assert.equal(MODELS[id], model);
    assert.equal(gattForModel(id), GATT);
  }
  assert.equal(new Set(MODEL_IDS).size, 3);
  // @ts-expect-error runtime guard for an unknown model key
  assert.throws(() => profile('constructor'));
  // @ts-expect-error runtime guard for an unknown model key
  assert.throws(() => profile('FELICITA'));
  assert.equal(GATT.service, '0000ffe0-0000-1000-8000-00805f9b34fb');
  assert.equal(GATT.notify, '0000ffe1-0000-1000-8000-00805f9b34fb');
  assert.equal(GATT.write, GATT.notify);
  assert.equal(Object.isFrozen(GATT), true);
  assert.equal(GATT_FELICITA, GATT);
  assert.equal(normalizeUuid('FFE0'), GATT.service);
  assert.equal(normalizeUuid('FFE1'), GATT.notify);
  assert.equal(normalizeUuid('0000FFE1-0000-1000-8000-00805F9B34FB'), GATT.notify);
});

test('advertisement matching requires the FELICITA name and never claims FFE0 alone', () => {
  const expectedHint = {
    models: ['FELICITA_ARC', 'FELICITA_PARALLEL', 'FELICITA_INCLINE'],
    source: 'name',
    confirmed: false,
  };
  for (const name of ['FELICITA', 'felicita', 'Felicita Arc', 'Scale-FELICITA-2']) {
    assert.deepEqual(identifyAdvertisement(name, ['ffe0', 'fee0']), expectedHint);
  }
  const first = identifyAdvertisement('FELICITA');
  const second = identifyAdvertisement('felicita');
  assert.ok(first && second);
  assert.notEqual(first.models, second.models);
  for (const name of [null, undefined, '', 'Scale', 'FELICIT']) {
    assert.equal(identifyAdvertisement(name), undefined);
  }
  assert.equal(identifyAdvertisement(null, ['ffe0']), undefined);
  assert.equal(identifyAdvertisement(null, ['FFE0', 'FEE0']), undefined);
  assert.equal(identifyAdvertisement('Other scale', ['ffe0', 'fee0']), undefined);
  assert.equal(identifyAdvertisement('FELICITA')?.source, 'name');
});

test('Base64 helper round trips without Node runtime APIs', () => {
  for (let size = 0; size < 40; size++) {
    const bytes = Uint8Array.from({ length: size }, (_, index) => (index * 37) % 256);
    assert.deepEqual(fromBase64(toBase64(bytes)), bytes);
  }
  assert.throws(() => fromBase64('!!!!'), TypeError);
});
