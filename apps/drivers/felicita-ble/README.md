# Felicita Arc / Parallel / Incline BLE Driver

An independent TypeScript implementation of the shared Felicita BLE scale protocol used by the Felicita Arc, Parallel, and Incline. The protocol was reverse-engineered from community evidence: Beanconqueror's Felicita implementation and readme, `domstarkey/felicita`, `Cheerpipe/Advanced-Shot-Stopper` EspressoScaleBLE, and AcaiaArduinoBLE. Community compatibility tables (such as the Profitec-Move-2.0-BLE-Adapter-Acaia README listing "Felicita Arc / Parallel / Incline") and Beanstats documentation (noting that Arc and Incline integrations support weight, timer commands, battery level, and tare) report these models share the same protocol. No GPL Beanconqueror source code was copied; the driver is implemented independently from the documented protocol facts.

This package has **not** been validated against physical Felicita hardware. Arc is the primary reverse-engineering evidence baseline; Parallel and Incline are community-reported protocol-compatible variants pending physical validation. The protocol facts and example frames are static/community evidence, and driver tests use fake transports only.

| Model ID | Product | Evidence status | Coverage |
| --- | --- | --- | --- |
| `FELICITA_ARC` | Felicita Arc | Primary reverse-engineering baseline | Shared FFE0/FFE1 18-byte frames, weight/unit/battery, tare and timer/precision/unit commands |
| `FELICITA_PARALLEL` | Felicita Parallel | Community-reported protocol-compatible variant; not hardware-validated | Same shared protocol, commands, and limits |
| `FELICITA_INCLINE` | Felicita Incline | Community-reported protocol-compatible variant; not hardware-validated | Same shared protocol, commands, and limits |

All three model IDs share the same GATT profile, 18-byte frame protocol, commands, and limits. No per-model protocol differences are verified, and none are invented. `SCALE_MODEL_IDS` and `ScaleModelId` are exported aliases for future app integration. `DEFAULT_MODEL` is `'FELICITA_ARC'`, the evidence baseline.

There is no model-query command and the `FELICITA` advertised name cannot distinguish Arc, Parallel, and Incline. `identifyAdvertisement` and `scanFelicita` therefore return all compatible candidates:

```ts
{ models: ['FELICITA_ARC', 'FELICITA_PARALLEL', 'FELICITA_INCLINE'], source: 'name', confirmed: false }
```

The host chooses which candidate model to store and pass to the driver/transport. Advertised name matching is case-insensitive containment of `felicita`; generic `FFE0`/`FEE0` service UUIDs alone never claim any model. The advertised name plus a valid 18-byte notification frame is the only available identity evidence.

## Checks

```sh
npm ci --legacy-peer-deps
npm test
npm run check
npm run lint
npm run build
```

## Native readiness and bonding

No OS bonding or pairing is reported as needed for these Felicita models. There is no documented checksum, no link heartbeat, and no native bonding callback in this package.

Supply a `BleTransport` whose `open()` resolves only when the native connection and notification path are ready. The core import does not load a native BLE library. The optional `ble-plx` export is a GATT transport adapter for hosts that already manage OS readiness. The app uses one connection owner per device; do not connect another adapter to the same device simultaneously.

GATT uses standard 16-bit base UUID expansion:

- service `0000ffe0-0000-1000-8000-00805f9b34fb`
- characteristic `0000ffe1-0000-1000-8000-00805f9b34fb`, used for **both** notifications and command writes

`PlxTransport` verifies that it finds one `FFE1` characteristic that is both notifiable and writable, uses `'notification'` monitoring on `FFE1`, and supports write mode `auto` (with response when available, otherwise without response) as well as explicit `withResponse`/`withoutResponse`. It validates the default ATT payload limit and rejects oversized writes instead of fragmenting. It accepts `FELICITA_ARC`, `FELICITA_PARALLEL`, or `FELICITA_INCLINE` and defaults to `DEFAULT_MODEL` (`FELICITA_ARC`).

## Native transport integration

```ts
import { DEFAULT_MODEL, FelicitaDriver, identifyAdvertisement } from '@espr/felicita-ble';

// identifyAdvertisement(device.name, device.serviceUUIDs)?.models contains all three candidates.
const selectedModel = DEFAULT_MODEL; // or a host-selected 'FELICITA_PARALLEL' / 'FELICITA_INCLINE'
const driver = new FelicitaDriver(nativeTransport, selectedModel);
const unsubscribe = driver.onEvent((event) => {
  if (event.type === 'measurement') {
    console.log(event.sample.model, event.sample.weightGrams, event.sample.receivedAtMonotonicMs);
  }
  if (event.type === 'error') {
    console.error(event.error);
  }
});
await driver.connect();
await driver.initialize();
// Invoke these only for the corresponding user controls.
await driver.tare();
await driver.startTimer();
await driver.pauseTimer();
await driver.toggleUnit();
unsubscribe();
await driver.disconnect();
```

`FelicitaDriver` accepts `(transport)`, `(transport, options?)`, or `(transport, modelId, options?)`. Without a model it defaults to `DEFAULT_MODEL` (`FELICITA_ARC`). `new FelicitaDriver(transport, 'FELICITA_PARALLEL')` and `new FelicitaDriver(transport, 'FELICITA_INCLINE')` produce profiles with the requested model ID. A `BleTransport.model`, when present, must match the requested model ID.

## Protocol

Every notification must be exactly 18 bytes. Notification fragmentation is not assumed; malformed lengths and fields emit `ProtocolError` error events and never count as initialization evidence.

| Bytes (0-based) | Meaning |
| --- | --- |
| `0..1` | Header `0x01 0x02` (validated) |
| `2` | Sign ASCII: `0x2B` `+`, `0x2D` `-`; community implementations also tolerate `0x20` space or `0x00` as positive. Other values reject. |
| `3..8` | Six ASCII digits `'0'..'9'`. Grams imply two decimals (`integer / 100`); every source and the real captures agree on this. The ounce layout is **unverified**: community sources disagree between three implied decimals (`integer / 1000`, `domstarkey/felicita`) and four (`integer / 10000`, `miguelangel-nubla/homeassistant_felicita_scale` and `pepcox/FelicitaScaleController-Arduino`). This driver currently uses `/ 1000`. All six bytes are validated. |
| `9..10` | Unit ASCII decoded, trimmed and lowercased: only `" g"` or `"oz"` are accepted |
| `11..14` | Unknown/unverified bytes; preserved as `unknownBytes` and not parsed as a timer |
| `15` | Battery raw byte. Community calibration is linear from 129 (empty) to 158 (full), rounded and clamped to 0..100 (`round((clamp(raw,129,158) - 129) / 29 * 100)`). Raw and percent are exposed. |
| `16..17` | Tail bytes in the sample are CR/LF; not required for validity and preserved as `tailBytes` |

Gram readings normalize to grams with `/ 100`. Ounce readings normalize to grams with `integer / 1000 * 28.349523125`. Weight is signed; negative zero is normalized to `0`.

**Ounce caveat:** no community source was found that documents a real ounce-mode capture, and the two candidate layouts differ by a factor of ten. Until an ounce frame has been captured on real hardware, treat `weight` and `weightGrams` for `unit === 'oz'` as unverified (`digits` and `rawValue` are exact regardless). To settle it: switch the scale to ounces, log `measurement.digits`, and compare them with the displayed value.

Known sample from the Beanconqueror readme:

```text
[1,2,43,48,48,48,48,48,48,32,103,83,79,48,34,137,13,10]
```

This decodes as `+0.00 g`, unit `g`, unknown bytes `[83, 79, 48, 34]`, tail `[13, 10]`, and battery raw 137 → 28%. Six digits `"101010"` in grams decode to `1010.10 g`.

No scale-reported timer or flow is verified. Bytes `11..14` are **not** interpreted as a timer; `Measurement.timerSeconds` is always `null`, `ScaleSample.flowGramsPerSecond` is always `null`, and the driver never emits timer events from weight frames. Those four unknown bytes are preserved raw on the measurement as `unknownBytes`. (EspressoScaleBLE declares an ASCII timer in bytes 9..13, but real captures carry the unit in bytes 9..10 there, so that decode does not match observed frames.)

### Reference cross-check

The following were cross-checked against community implementations, with no code copied:

- Header `0x01 0x02`, 18-byte length, digits at bytes 3..8 and the battery byte at 15: Beanconqueror, Decent de1app and the Home Assistant integrations agree.
- Real captures decode as expected: the Beanconqueror readme sample (battery byte 137) and an Arc sniff posted on kaffee-netz (`01 02 2B 30 30 30 30 30 30 20 67 43 E3 4F 22 9A 0D 0A`, battery byte 154).
- Sign bytes `+`, `-`, space and `0x00`: EspressoScaleBLE accepts the same set.
- Battery range 129..158: Beanconqueror, `miguelangel-nubla/homeassistant_felicita_scale` and Decent de1app use it. pyfelicita (137..161) and pepcox (137..152) differ; pepcox's range would reject the observed byte 154, so it was not followed.
- Command bytes `0x52`, `0x53`, `0x43`, `0x54`, `0x55` and the mode byte `0x32`: consistent across Beanconqueror, pyfelicita, both Home Assistant integrations, EspressoScaleBLE, AcaiaArduinoBLE and Decent de1app.

## Commands and quirks

Commands are a single ASCII byte written to `FFE1`. There is no protocol ACK and no documented checksum. `CommandResult` returns `{ command, confirmation: 'transport' }` after native write completion.

| Method | Byte | ASCII | Notes |
| --- | --- | --- | --- |
| `tare()` | `0x54` | `T` | Sends a single `T`, matching Beanconqueror |
| `startTimer()` | `0x52` | `R` | Start timer |
| `pauseTimer()` | `0x53` | `S` | Stop/pause timer |
| `resetTimer()` | `0x43` | `C` | Reset timer |
| `toggleTimer()` | `0x42` | `B` | Unverified. Beanconqueror names `0x42` "toggle timer" but never sends it; pyfelicita names `0x42` "toggle beep". Not sent automatically. |
| `togglePrecision()` | `0x44` | `D` | Toggle precision |
| `toggleUnit()` | `0x55` | `U` | Toggle unit |
| `setWeightTimerMode()` | `0x32` | `2` | Community reverse-engineered wake state (EspressoScaleBLE/AcaiaArduinoBLE); Beanconqueror does not send it. Never sent automatically during connect/initialize. |

Tare reliability quirk: some community implementations send `0x43` then `0x54` after about 200 ms (pepcox/FelicitaScaleController-Arduino, reverse-engineered from the official Android app), while Beanconqueror, the Home Assistant integrations, EspressoScaleBLE and Decent de1app send only `0x54`. `tare()` sends a single `0x54`. If a host wants to prepare with a reset, call `resetTimer()` explicitly before `tare()`; there is no automatic prepare sequence.

Commands are serialized FIFO and never retried automatically. Default command timeout is 5000 ms. Default minimum write gap is 100 ms, a conservative choice; Beanconqueror issue #607 asked for a Felicita-specific command delay of 80 ms. The gap is configurable including `0` via `minWriteGapMs`. Clock/timer functions are injectable with `DriverClock`/`now` for deterministic tests.

No mutation command is sent automatically during connect or initialize.

## Lifecycle, measurements and errors

- One driver instance per device. `connect()` opens the transport, subscribes and starts a new generation; `disconnect()` invalidates the generation and closes only this transport.
- `initialize()` requires a connected session. There is no query handshake, so initialization waits for the first valid 18-byte notification frame (bounded by `timeoutMs`) to confirm the protocol/data path. A valid frame received between `connect()` and `initialize()` is remembered and resolves initialization immediately without hanging. Malformed frames do not count as evidence; timeout with no valid frame (including malformed-only traffic) fails the session.
- Once the first valid frame is verified, `initialize({ onIdentified })` awaits the optional early identity milestone callback before marking ready and emitting `{ type: 'ready', ready: true }`. Measurements received after connect emit measurement events even before ready; all mutation commands remain gated until ready.
- `DriverEvent` union: `connection`, `ready`, `measurement`, `response`, `tx`, `error`. Samples include `model`, `generation`, monotonic `receivedAtMonotonicMs`, `weightGrams`, `flowGramsPerSecond: null`, and a snapshot `measurement`. Getter and event snapshots copy raw byte arrays so consumers cannot mutate internal state.
- Malformed notifications emit `ProtocolError` error events without invalidating a healthy session; a backward-moving monotonic clock emits `ProtocolError` without replacing the last sample. Native write failures, transport errors, command timeout and initialization timeout invalidate the session and reject active/queued work. Reconnect and initialize rather than replaying commands.
- Late callbacks and failures from an old generation never mutate a new session.

## Tests and limitations

Tests use `node:test` and fake transports/native adapters. They cover the Beanconqueror sample, 1010.10 g, signs, grams/ounces normalization, battery clamping/rounding, unknown bytes, malformed frames, exact command bytes, initialization waiting and pre-initialize frame races, malformed-only timeout failure, gating, FIFO pacing, default/configurable gaps, no automatic retries, disconnect/late callbacks, snapshots, monotonic timestamps, all three model profiles and constructor paths, discovery returning all candidate models while never claiming `FFE0` alone, and the optional `ble-plx` adapter/scan helper.

Physical hardware behavior, per-model compatibility differences across Arc, Parallel, and Incline, firmware quirks, OS Bluetooth stack timing, and command reliability remain unverified. Parallel and Incline remain community-reported protocol-compatible variants pending physical validation; no model-specific protocol differences are invented. OTA, pairing, host UI, and automatic brewing behavior are outside this package.

## Physical-device verification checklist

The following items cannot be settled from community sources or fake
transports and must be checked on real Arc, Parallel, and Incline hardware
before relying on them.

### 1. Ounce-mode decimal scaling (high priority)

No community source with a real ounce-mode capture was found, and the
references disagree by a factor of ten: this driver divides six digits by
`1000` (three implied decimals, as in `domstarkey/felicita`), while
`miguelangel-nubla/homeassistant_felicita_scale` and
`pepcox/FelicitaScaleController-Arduino` divide by `10000` (four implied
decimals). `rawValue` and `digits` are exact either way; only `weight` and
`weightGrams` for `unit === 'oz'` depend on this choice.

- Switch the scale to ounces (using `toggleUnit()` or the physical button) and
  place a known weight on it.
- Log `measurement.digits`, `measurement.unit`, `measurement.weight`, and the
  display value. If the parsed weight is ten times too large or small, change
  the ounce divisor in `responses.ts` and update the ounce tests.

### 2. Meaning of command `0x42` (`toggleTimer()`)

Beanconqueror defines `0x42` as a timer toggle but never sends it; pyfelicita
names the same byte "toggle beep". The driver never sends it automatically.

- On a scale you can safely test with, send only `toggleTimer()` while awake
  and observe whether the timer starts/stops or the scale beeps.
- If it is a beep toggle (or has no confirmed useful effect), rename or remove
  the method and document the result instead of leaving the ambiguous name.

### 3. Commands, timing, and model compatibility

Verify on each model (Arc, Parallel, Incline) and firmware release:

- `tare()` sending only `0x54` reliably tares. Some community implementations
  send `0x43` then `0x54` after about 200 ms; if a single `0x54` is unreliable
  on the tested hardware, confirm the prepare sequence and add an explicit
  option rather than changing the default silently.
- Timer commands `0x52`/`0x53`/`0x43`, precision toggle `0x44`, unit toggle
  `0x55`, and the wake state `0x32` (never sent automatically) work and do not
  disturb the weight stream.
- Weight frames for grams, negative weights, and battery readings behave as
  decoded; in particular, confirm the battery mapping 129..158 against the
  scale display while charging and discharging, since other community sources
  use different ranges (137..152 or 137..161).
- Per-model compatibility for Parallel and Incline: confirm that GATT
  FFE0/FFE1, 18-byte notifications, command bytes, and battery byte match the
  Arc baseline, or record any differences in the model profiles.
- Default write gap of 100 ms (Beanconqueror issue #607 requested 80 ms for
  Felicita Arc) is accepted by the scale without dropped or coalesced
  commands; tune `minWriteGapMs` if needed.
