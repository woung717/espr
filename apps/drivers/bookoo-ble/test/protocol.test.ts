import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  autoModeTimerAction,
  commands,
  decodeCommand,
  decodeFrame,
  encodeCommand,
  encodeFrame,
  GATT,
  gattForModel,
  identifyAdvertisement,
  MODEL_IDS,
  MODELS,
  normalizeUuid,
  ProtocolError,
  parseResponse,
  profile,
  SCALE_MODEL_IDS,
  xorChecksum,
} from '../src';
import { fromBase64, toBase64 } from '../src/base64';

const hex = (bytes: ArrayLike<number>) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(' ');

function measurementFrame(
  options: {
    timer?: number;
    unit?: number;
    weightSign?: number;
    weight?: number;
    flowSign?: number;
    flow?: number;
    battery?: number;
    standby?: number;
    buzzer?: number;
    smoothing?: number;
  } = {},
) {
  const {
    timer = 0,
    unit = 1,
    weightSign = 0x2b,
    weight = 0,
    flowSign = 0x2b,
    flow = 0,
    battery = 50,
    standby = 0,
    buzzer = 0,
    smoothing = 0,
  } = options;
  return encodeFrame(0x0b, [
    (timer >> 16) & 0xff,
    (timer >> 8) & 0xff,
    timer & 0xff,
    unit,
    weightSign,
    (weight >> 16) & 0xff,
    (weight >> 8) & 0xff,
    weight & 0xff,
    flowSign,
    (flow >> 8) & 0xff,
    flow & 0xff,
    battery,
    (standby >> 8) & 0xff,
    standby & 0xff,
    buzzer,
    smoothing,
    0,
  ]);
}

function autoModeFrame(options: {
  state: number;
  timer: number;
  weightSign: number;
  weight: number;
  resultSign: number;
  result: number;
}) {
  return encodeFrame(0x0d, [
    options.state,
    (options.timer >> 16) & 0xff,
    (options.timer >> 8) & 0xff,
    options.timer & 0xff,
    options.weightSign,
    (options.weight >> 16) & 0xff,
    (options.weight >> 8) & 0xff,
    options.weight & 0xff,
    options.resultSign,
    (options.result >> 8) & 0xff,
    options.result & 0xff,
    0,
    0,
    0,
    0,
    0,
    0,
  ]);
}

test('exact command frames and documented XOR checksums', () => {
  const vectors: [string, Uint8Array, string][] = [
    ['tare', commands.tare(), '03 0a 01 00 00 08'],
    ['beep 0', commands.setBeepLevel(0), '03 0a 02 00 00 0b'],
    ['beep 1', commands.setBeepLevel(1), '03 0a 02 00 01 0a'],
    ['beep 2', commands.setBeepLevel(2), '03 0a 02 00 02 09'],
    ['beep 3', commands.setBeepLevel(3), '03 0a 02 00 03 08'],
    ['auto-off 5', commands.setAutoOffMinutes(5), '03 0a 03 00 05 0f'],
    ['auto-off 30', commands.setAutoOffMinutes(30), '03 0a 03 00 1e 14'],
    ['start timer', commands.startTimer(), '03 0a 04 00 00 0d'],
    ['pause timer', commands.pauseTimer(), '03 0a 05 00 00 0c'],
    ['reset timer', commands.resetTimer(), '03 0a 06 00 00 0f'],
    ['tare and start', commands.tareAndStartTimer(), '03 0a 07 00 00 0e'],
    ['smoothing off', commands.setFlowSmoothing(false), '03 0a 08 00 00 01'],
    ['smoothing on', commands.setFlowSmoothing(true), '03 0a 08 01 00 00'],
    ['firmware', commands.getFirmwareVersion(), '03 0a 0a 00 00 03'],
    ['powder 0.1', commands.setPowderWeight(0.1), '03 0a 0d 00 01 05'],
    ['powder 18.2', commands.setPowderWeight(18.2), '03 0a 0d 00 b6 b2'],
    ['powder 999.9', commands.setPowderWeight(999.9), '03 0a 0d 27 0f 2c'],
    ['shutdown', commands.requestShutdown(), '03 0a 15 00 00 1c'],
    ['reset auto-off', commands.resetAutoOffCountdown(), '03 0a 25 00 00 2c'],
  ];
  for (const [name, frame, expected] of vectors) {
    assert.equal(hex(frame), expected, name);
    assert.equal(frame.length, 6, name);
    assert.equal(frame[5], xorChecksum(frame, 0, 5), name);
    const decoded = decodeCommand(frame);
    assert.equal(decoded.command, frame[2], name);
    assert.equal(decoded.data1, frame[3], name);
    assert.equal(decoded.data2, frame[4], name);
  }
  assert.equal(commands.stopTimer().length, 6);
  assert.equal(hex(commands.stopTimer()), '03 0a 05 00 00 0c');
  assert.equal(hex(encodeCommand(0x04, 0, 0)), '03 0a 04 00 00 0d');
  assert.equal(hex(encodeCommand(0x0a, 0, 0)), '03 0a 0a 00 00 03');
  assert.equal(hex(commands.setBeepLevel(4, 5)), '03 0a 02 00 04 0f');
  assert.equal(hex(commands.setBeepLevel(5, 5)), '03 0a 02 00 05 0e');
});

test('command builder input validation rejects bad types and ranges', () => {
  for (const bad of [-1, 4, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => commands.setBeepLevel(bad), RangeError);
  }
  assert.throws(() => commands.setBeepLevel('1' as unknown as number), TypeError);
  assert.throws(() => commands.setBeepLevel(6, 5), RangeError);
  assert.throws(() => commands.setBeepLevel(4, 3), RangeError);
  assert.throws(() => commands.setBeepLevel(0, 6), RangeError);
  for (const bad of [4, 31, 5.5, Number.NaN]) {
    assert.throws(() => commands.setAutoOffMinutes(bad), RangeError);
  }
  assert.throws(() => commands.setAutoOffMinutes('5' as unknown as number), TypeError);
  assert.throws(() => commands.setFlowSmoothing('true' as unknown as boolean), TypeError);
  for (const bad of [0, 0.09, 1000, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => commands.setPowderWeight(bad), RangeError);
  }
  assert.throws(() => commands.setPowderWeight('18.2' as unknown as number), TypeError);
  assert.throws(() => encodeCommand(256), RangeError);
  assert.throws(() => encodeCommand(1, -1), RangeError);
  assert.throws(() => encodeCommand(1, 0, 1.2), RangeError);
  assert.throws(() => encodeCommand('1' as unknown as number), TypeError);
  assert.throws(() => decodeCommand(Uint8Array.of(3, 0x0a)), ProtocolError);
  assert.throws(() => decodeCommand(Uint8Array.of(3, 0x0a, 1, 0, 0, 0)), ProtocolError);
  const bad = commands.startTimer();
  bad[5] ^= 1;
  assert.throws(() => decodeCommand(bad), /checksum/i);
});

test('20-byte frame encode/decode and structural rejection', () => {
  const frame = encodeFrame(0x0b, [1, 2, 3]);
  assert.equal(frame.length, 20);
  assert.equal(frame[0], 0x03);
  assert.equal(frame[1], 0x0b);
  assert.deepEqual([...frame.slice(2, 5)], [1, 2, 3]);
  assert.equal(frame[19], xorChecksum(frame, 0, 19));
  const decoded = decodeFrame(frame);
  assert.equal(decoded.type, 0x0b);
  assert.equal(decoded.payload.length, 17);
  assert.deepEqual([...decoded.payload.slice(0, 3)], [1, 2, 3]);
  assert.deepEqual([...decoded.raw], [...frame]);
  frame[2] = 99;
  assert.equal(decoded.payload[0], 1);
  assert.equal(decoded.raw[2], 1);

  for (const length of [0, 1, 19, 21]) {
    assert.throws(
      () => decodeFrame(new Uint8Array(length)),
      (error: unknown) => error instanceof ProtocolError && error.reason === 'invalidLength',
    );
  }
  const wrongHeader = encodeFrame(0x0b);
  wrongHeader[0] = 0x04;
  wrongHeader[19] = xorChecksum(wrongHeader, 0, 19);
  assert.throws(
    () => decodeFrame(wrongHeader),
    (error: unknown) => error instanceof ProtocolError && error.reason === 'invalidHeader',
  );
  const badChecksum = encodeFrame(0x0b);
  badChecksum[19] ^= 0x01;
  assert.throws(
    () => decodeFrame(badChecksum),
    (error: unknown) => error instanceof ProtocolError && error.reason === 'checksumMismatch',
  );
  assert.throws(() => decodeFrame([0] as unknown as Uint8Array), TypeError);
  assert.throws(() => encodeFrame(256), RangeError);
  assert.throws(() => encodeFrame(0x0b, new Array(18).fill(0)), RangeError);
});

test('model profiles, capability differences, GATT UUIDs and Ultra/Mini discovery', () => {
  assert.deepEqual([...MODEL_IDS], ['BOOKOO_THEMIS_ULTRA', 'BOOKOO_THEMIS_MINI']);
  assert.deepEqual([...SCALE_MODEL_IDS], [...MODEL_IDS]);
  assert.equal(Object.isFrozen(MODELS), true);
  assert.equal(Object.isFrozen(MODELS.BOOKOO_THEMIS_ULTRA), true);
  assert.equal(Object.isFrozen(MODELS.BOOKOO_THEMIS_MINI), true);
  const ultra = profile('BOOKOO_THEMIS_ULTRA');
  const mini = profile('BOOKOO_THEMIS_MINI');
  assert.equal(ultra.id, 'BOOKOO_THEMIS_ULTRA');
  assert.equal(mini.id, 'BOOKOO_THEMIS_MINI');
  assert.equal(ultra.requiresBond, false);
  assert.equal(mini.requiresBond, false);
  assert.equal(ultra.supportsFirmwareQuery, true);
  assert.equal(mini.supportsFirmwareQuery, false);
  assert.equal(ultra.supportsAutoModeEvents, true);
  assert.equal(mini.supportsAutoModeEvents, false);
  assert.equal(ultra.supportsPowderWeight, true);
  assert.equal(mini.supportsPowderWeight, false);
  assert.equal(ultra.beepLevelMax, 3);
  assert.equal(mini.beepLevelMax, 5);
  assert.equal(Object.isFrozen(ultra.commandNotes), true);
  assert.equal(Object.isFrozen(mini.commandNotes), true);
  assert.notEqual(ultra.commandNotes.shutdown, mini.commandNotes.shutdown);
  assert.throws(() => profile('constructor' as unknown as 'BOOKOO_THEMIS_ULTRA'), TypeError);
  assert.throws(() => profile('UNKNOWN' as unknown as 'BOOKOO_THEMIS_ULTRA'), TypeError);
  assert.equal(GATT.service, '00000ffe-0000-1000-8000-00805f9b34fb');
  assert.equal(GATT.notify, '0000ff11-0000-1000-8000-00805f9b34fb');
  assert.equal(GATT.write, '0000ff12-0000-1000-8000-00805f9b34fb');
  assert.equal(Object.isFrozen(GATT), true);
  assert.equal(gattForModel('BOOKOO_THEMIS_ULTRA'), GATT);
  assert.equal(gattForModel('BOOKOO_THEMIS_MINI'), GATT);
  assert.throws(() => gattForModel('UNKNOWN' as unknown as 'BOOKOO_THEMIS_ULTRA'), TypeError);
  assert.equal(normalizeUuid('0FFE'), GATT.service);
  assert.equal(normalizeUuid('FF11'), GATT.notify);
  assert.equal(normalizeUuid('0000FF12-0000-1000-8000-00805F9B34FB'), GATT.write);

  for (const name of [
    'BOOKOO_SC U ABCD',
    'bookoo_sc u 1234',
    'BOOKOO_SC_U_1234',
    'BOOKOO_SC_U_123',
    'BOOKOO_SC U 715097',
    'BOOKOO_SC_U 123-456',
    'OOKOO_SC U ABCD',
    'ookoo_sc_u_abcd',
    '  BOOKOO_SC U ABCD  ',
  ]) {
    const hint = identifyAdvertisement(name, ['0ffe']);
    assert.equal(hint?.model, 'BOOKOO_THEMIS_ULTRA', name);
    assert.equal(hint?.source, 'name', name);
    assert.equal(hint?.serviceAdvertised, true, name);
  }
  assert.equal(identifyAdvertisement('BOOKOO_SC U 715097', [GATT.service])?.suffix, '715097');
  for (const name of [
    'BOOKOO_SC 1234',
    'bookoo_sc abcd',
    'BOOKOO_SC_1234',
    'BOOKOO_SC_5678',
    'BOOKOO_SC 715097',
    'BOOKOO_SC 12',
    'OOKOO_SC 1234',
    'ookoo_sc_abcd',
    '  BOOKOO_SC 1234  ',
  ]) {
    const hint = identifyAdvertisement(name, ['0ffe']);
    assert.equal(hint?.model, 'BOOKOO_THEMIS_MINI', name);
    assert.equal(hint?.source, 'name', name);
    assert.equal(hint?.serviceAdvertised, true, name);
  }
  assert.equal(identifyAdvertisement('BOOKOO_SC 715097', [GATT.service])?.suffix, '715097');
  for (const name of [
    null,
    undefined,
    '',
    'BOOKOO_SC U',
    'BOOKOO_SC_U',
    'BOOKOO_SCU1234',
    'BOOKOO_SC',
    'BOOKOO_SC U ABCD X',
    'NOT_BOOKOO_SC U ABCD',
    'NOT_BOOKOO_SC 1234',
  ]) {
    assert.equal(identifyAdvertisement(name, ['0ffe']), undefined, String(name));
  }
  // A bare service advertisement is never sufficient for either model.
  assert.equal(identifyAdvertisement(undefined, ['0ffe']), undefined);
  assert.equal(identifyAdvertisement('BOOKOO_SC U ABCD')?.serviceAdvertised, false);
  assert.equal(identifyAdvertisement('BOOKOO_SC 1234')?.serviceAdvertised, false);
  assert.notEqual(
    identifyAdvertisement('BOOKOO_SC U ABCD')?.model,
    identifyAdvertisement('BOOKOO_SC ABCD')?.model,
  );
});

test('measurement decoding preserves signed hundredths, units, timer and battery', () => {
  const frame = decodeFrame(
    measurementFrame({
      timer: 123456,
      unit: 1,
      weightSign: 0x2b,
      weight: 1234,
      flowSign: 0x2b,
      flow: 45,
      battery: 87,
      standby: 120,
      buzzer: 2,
      smoothing: 1,
    }),
  );
  const response = parseResponse(frame);
  assert.equal(response.kind, 'measurement');
  if (response.kind !== 'measurement') {
    assert.fail('expected measurement');
  }
  assert.equal(response.timerMilliseconds, 123456);
  assert.equal(response.timerSeconds, 123.456);
  assert.equal(response.unitRaw, 1);
  assert.equal(response.unit, 'g');
  assert.equal(response.weightSign, '+');
  assert.equal(response.weightRaw, 1234);
  assert.equal(response.weightGrams, 12.34);
  assert.equal(response.flowSign, '+');
  assert.equal(response.flowRaw, 45);
  assert.equal(response.flowGramsPerSecond, 0.45);
  assert.equal(response.batteryPercent, 87);
  assert.equal(response.standbyRaw, 120);
  assert.equal(response.standbyMinutes, 12);
  assert.equal(response.buzzer, 2);
  assert.equal(response.smoothingRaw, 1);
  assert.equal(response.smoothing, true);

  const negative = parseResponse(
    decodeFrame(
      measurementFrame({
        weightSign: 0x2d,
        weight: 1234,
        flowSign: 0x2d,
        flow: 7,
        unit: 2,
      }),
    ),
  );
  assert.equal(negative.kind, 'measurement');
  if (negative.kind === 'measurement') {
    assert.equal(negative.weightRaw, -1234);
    assert.equal(negative.weightGrams, -12.34);
    assert.equal(negative.flowRaw, -7);
    assert.equal(negative.flowGramsPerSecond, -0.07);
    // Even when the unit flag says ounces, the documented payload value is grams.
    assert.equal(negative.unitRaw, 2);
    assert.equal(negative.unit, 'oz');
    assert.equal(negative.weightGrams, -12.34);
  }

  const unknownUnit = parseResponse(decodeFrame(measurementFrame({ unit: 9, weight: 250 })));
  assert.equal(unknownUnit.kind, 'measurement');
  if (unknownUnit.kind === 'measurement') {
    assert.equal(unknownUnit.unitRaw, 9);
    assert.equal(unknownUnit.unit, null);
    assert.equal(unknownUnit.weightGrams, 2.5);
  }

  const zero = parseResponse(
    decodeFrame(measurementFrame({ weightSign: 0x2d, weight: 0, flowSign: 0x2d, flow: 0 })),
  );
  assert.equal(zero.kind, 'measurement');
  if (zero.kind === 'measurement') {
    assert.equal(Object.is(zero.weightRaw, -0), false);
    assert.equal(Object.is(zero.weightGrams, -0), false);
    assert.equal(Object.is(zero.flowRaw, -0), false);
    assert.equal(Object.is(zero.flowGramsPerSecond, -0), false);
  }

  assert.equal(parseResponse(decodeFrame(measurementFrame({ battery: 0 }))).kind, 'measurement');
  assert.equal(parseResponse(decodeFrame(measurementFrame({ battery: 100 }))).kind, 'measurement');
  assert.throws(
    () => parseResponse(decodeFrame(measurementFrame({ battery: 101 }))),
    (error: unknown) => error instanceof ProtocolError && error.reason === 'invalidBattery',
  );
  assert.throws(
    () => parseResponse(decodeFrame(measurementFrame({ weightSign: 0x00 }))),
    (error: unknown) => error instanceof ProtocolError && error.reason === 'invalidSign',
  );
  assert.throws(
    () => parseResponse(decodeFrame(measurementFrame({ flowSign: 0x20 }))),
    (error: unknown) => error instanceof ProtocolError && error.reason === 'invalidSign',
  );
  assert.throws(
    () =>
      parseResponse({
        type: 0x0b,
        payload: new Uint8Array(16),
        raw: new Uint8Array(20),
      }),
    (error: unknown) => error instanceof ProtocolError && error.reason === 'invalidLength',
  );
});

test('firmware version response keeps raw high/low bytes without inventing a mapping', () => {
  const response = parseResponse(decodeFrame(encodeFrame(0x0c, [0x04, 0x00])));
  assert.deepEqual(response, {
    kind: 'firmwareVersion',
    versionRaw: 0x0400,
    versionHigh: 0x04,
    versionLow: 0x00,
  });
  const other = parseResponse(decodeFrame(encodeFrame(0x0c, [0x01, 0x02, 0xff])));
  assert.deepEqual(other, {
    kind: 'firmwareVersion',
    versionRaw: 0x0102,
    versionHigh: 0x01,
    versionLow: 0x02,
  });
});

test('automatic-mode event states, signed fields and timer helper', () => {
  const expected = ['stopped', 'started', 'ready', 'exitReady', 'exitDone'] as const;
  for (let state = 0; state < expected.length; state++) {
    const response = parseResponse(
      decodeFrame(
        autoModeFrame({
          state,
          timer: 1000,
          weightSign: 0x2b,
          weight: 100,
          resultSign: 0x2b,
          result: 10,
        }),
      ),
    );
    assert.equal(response.kind, 'autoMode');
    if (response.kind === 'autoMode') {
      assert.equal(response.state, expected[state]);
      assert.equal(response.stateCode, state);
    }
  }
  const detail = parseResponse(
    decodeFrame(
      autoModeFrame({
        state: 1,
        timer: 321000,
        weightSign: 0x2d,
        weight: 1850,
        resultSign: 0x2d,
        result: 150,
      }),
    ),
  );
  assert.equal(detail.kind, 'autoMode');
  if (detail.kind === 'autoMode') {
    assert.equal(detail.state, 'started');
    assert.equal(detail.stateCode, 1);
    assert.equal(detail.timerMilliseconds, 321000);
    assert.equal(detail.timerSeconds, 321);
    assert.equal(detail.weightSign, '-');
    assert.equal(detail.weightRaw, -1850);
    assert.equal(detail.weightGrams, -18.5);
    assert.equal(detail.resultSign, '-');
    assert.equal(detail.resultRaw, -150);
    assert.equal(detail.result, -1.5);
  }
  assert.equal(autoModeTimerAction('started'), 'start');
  assert.equal(autoModeTimerAction('stopped'), 'stop');
  for (const state of ['ready', 'exitReady', 'exitDone'] as const) {
    assert.equal(autoModeTimerAction(state), undefined);
  }
  assert.throws(
    () =>
      parseResponse(
        decodeFrame(
          autoModeFrame({
            state: 5,
            timer: 0,
            weightSign: 0x2b,
            weight: 0,
            resultSign: 0x2b,
            result: 0,
          }),
        ),
      ),
    (error: unknown) => error instanceof ProtocolError && error.reason === 'invalidState',
  );
  assert.throws(
    () =>
      parseResponse(
        decodeFrame(
          autoModeFrame({
            state: 0,
            timer: 0,
            weightSign: 0x00,
            weight: 0,
            resultSign: 0x2b,
            result: 0,
          }),
        ),
      ),
    ProtocolError,
  );
});

test('powder weight response uses weight * 100 and signed magnitude', () => {
  const positive = parseResponse(decodeFrame(encodeFrame(0x0f, [0x2b, 0x00, 0x09, 0xc4])));
  assert.deepEqual(positive, {
    kind: 'powderWeight',
    weightSign: '+',
    weightRaw: 2500,
    weightGrams: 25,
  });
  const negative = parseResponse(decodeFrame(encodeFrame(0x0f, [0x2d, 0x00, 0x00, 0x01])));
  assert.equal(negative.kind, 'powderWeight');
  if (negative.kind === 'powderWeight') {
    assert.equal(negative.weightRaw, -1);
    assert.equal(negative.weightGrams, -0.01);
  }
  assert.throws(
    () => parseResponse(decodeFrame(encodeFrame(0x0f, [0x00, 0, 0]))),
    (error: unknown) => error instanceof ProtocolError && error.reason === 'invalidSign',
  );
});

test('Mini measurement decoding matches the shared 0x0B layout and Ultra-only packets are unknown on Mini', () => {
  const measurement = parseResponse(
    decodeFrame(measurementFrame({ weight: 1234, flow: 45, timer: 123456, battery: 87 })),
    'BOOKOO_THEMIS_MINI',
  );
  assert.equal(measurement.kind, 'measurement');
  if (measurement.kind === 'measurement') {
    assert.equal(measurement.weightRaw, 1234);
    assert.equal(measurement.weightGrams, 12.34);
    assert.equal(measurement.flowRaw, 45);
    assert.equal(measurement.flowGramsPerSecond, 0.45);
    assert.equal(measurement.timerMilliseconds, 123456);
    assert.equal(measurement.batteryPercent, 87);
  }

  const firmwareFrame = encodeFrame(0x0c, [0x04, 0x00]);
  assert.equal(parseResponse(decodeFrame(firmwareFrame)).kind, 'firmwareVersion');
  const miniFirmware = parseResponse(decodeFrame(firmwareFrame), 'BOOKOO_THEMIS_MINI');
  assert.equal(miniFirmware.kind, 'unknown');
  if (miniFirmware.kind === 'unknown') {
    assert.equal(miniFirmware.type, 0x0c);
    assert.equal(miniFirmware.raw.length, 20);
  }

  const autoFrame = autoModeFrame({
    state: 0,
    timer: 1000,
    weightSign: 0x2b,
    weight: 100,
    resultSign: 0x2b,
    result: 10,
  });
  assert.equal(parseResponse(decodeFrame(autoFrame)).kind, 'autoMode');
  const miniAuto = parseResponse(decodeFrame(autoFrame), 'BOOKOO_THEMIS_MINI');
  assert.equal(miniAuto.kind, 'unknown');
  if (miniAuto.kind === 'unknown') {
    assert.equal(miniAuto.type, 0x0d);
  }
  const invalidAutoFrame = autoModeFrame({
    state: 5,
    timer: 0,
    weightSign: 0x2b,
    weight: 0,
    resultSign: 0x2b,
    result: 0,
  });
  assert.equal(parseResponse(decodeFrame(invalidAutoFrame), 'BOOKOO_THEMIS_MINI').kind, 'unknown');
  assert.throws(() => parseResponse(decodeFrame(invalidAutoFrame)), ProtocolError);

  const powderFrame = encodeFrame(0x0f, [0x2b, 0x00, 0x09, 0xc4]);
  assert.equal(parseResponse(decodeFrame(powderFrame)).kind, 'powderWeight');
  const miniPowder = parseResponse(decodeFrame(powderFrame), 'BOOKOO_THEMIS_MINI');
  assert.equal(miniPowder.kind, 'unknown');
  if (miniPowder.kind === 'unknown') {
    assert.equal(miniPowder.type, 0x0f);
  }
});

test('unknown frame types are preserved and copied, never parsed as weight', () => {
  const frame = decodeFrame(encodeFrame(0x77, [1, 2, 3]));
  const response = parseResponse(frame);
  assert.equal(response.kind, 'unknown');
  if (response.kind === 'unknown') {
    assert.equal(response.type, 0x77);
    assert.equal(response.payload.length, 17);
    assert.deepEqual([...response.payload.slice(0, 3)], [1, 2, 3]);
    assert.equal(response.raw.length, 20);
    response.payload[0] = 99;
    response.raw[0] = 99;
    assert.equal(frame.payload[0], 1);
    assert.equal(frame.raw[0], 3);
    const again = parseResponse(frame);
    assert.equal(again.kind, 'unknown');
    if (again.kind === 'unknown') {
      assert.equal(again.payload[0], 1);
      assert.equal(again.raw[0], 3);
    }
  }
});

test('Base64 helpers roundtrip without Node-specific runtime APIs', () => {
  for (let size = 0; size < 64; size++) {
    const bytes = Uint8Array.from({ length: size }, (_, i) => (i * 31 + 7) % 256);
    const encoded = toBase64(bytes);
    assert.equal(encoded, Buffer.from(bytes).toString('base64'));
    assert.deepEqual(fromBase64(encoded), bytes);
  }
  assert.throws(() => fromBase64('!!!!'), TypeError);
});
