# BOOKOO Themis Ultra and Mini BLE Driver

An independent TypeScript implementation of the BOOKOO Themis Ultra and Themis
Mini simple BLE protocols, based on the official BOOKOO protocol documentation:

- Ultra: <https://github.com/BooKooCode/OpenSource/blob/main/bookoo_ultra_scale/protocols.md>
- Mini: <https://github.com/BooKooCode/OpenSource/blob/main/bookoo_mini_scale/protocols.md>

(Both documents are MIT.) The package owns model profiles, discovery filtering,
frame validation, packet parsing, command encoding, pacing, and the per-device
command queue.

This implementation has not been validated against physical hardware. It is
independent of Beanconqueror: no Beanconqueror (GPL) code was copied. Every
command frame and checksum is computed programmatically from the documented
XOR rule (for example, start timer is `03 0A 04 00 00 0D`), not copied from
hardcoded community checksum tables.

A reference cross-check (no code copied) confirmed the wire format. The 20-byte
`0x0B` decode agrees with the Decaid BOOKOO driver and Beanconqueror parsers,
and the advertised name patterns agree with the BOOKOO help center (Mini
`BOOKOO_SC xxxx`, Ultra `BOOKOO_SC U XXXX`) and Decent's help center
(`BOOKOO_SC_U_XXX`). Beanconqueror and AcaiaArduinoBLE hardcode
`03 0A 04 00 00 0A`, `03 0A 05 00 00 0D`, `03 0A 06 00 00 0C` and
`03 0A 07 00 00 00` for the timer commands. Those trailing bytes do not satisfy
the documented XOR rule (correct values are `0D`, `0C`, `0F` and `0E`), so this
driver computes its own and rejects those frames as checksum mismatches.

## Models and capabilities

| Model | Model ID | Advertised name patterns | Documented notifications | Commands |
| --- | --- | --- | --- | --- |
| Themis Ultra | `BOOKOO_THEMIS_ULTRA` | `BOOKOO_SC U <serial>`, `BOOKOO_SC_U_<serial>` | `0x0B` measurement, `0x0C` firmware reply, `0x0D` automatic-mode event, `0x0F` powder weight | `0x01`–`0x08`, `0x0A`, `0x0D`, `0x15`, `0x25` |
| Themis Mini | `BOOKOO_THEMIS_MINI` | `BOOKOO_SC <serial>` (`BOOKOO_SC_<serial>` also tolerated) | `0x0B` measurement only | `0x01`–`0x08`, `0x15`, `0x25` |

`MODEL_IDS = ['BOOKOO_THEMIS_ULTRA', 'BOOKOO_THEMIS_MINI']` is exported along
with `SCALE_MODEL_IDS`, `ScaleModelId`/`ModelId` aliases, `MODELS`, `profile()`,
`GATT`, and `gattForModel()`. Each `ModelProfile` captures capability differences
so drivers do not branch on model names ad hoc:

- `supportsFirmwareQuery`: true on Ultra, false on Mini (`0x0A`/`0x0C`).
- `supportsAutoModeEvents`: true on Ultra, false on Mini (`0x0D`).
- `supportsPowderWeight`: true on Ultra, false on Mini (`0x0D` command and
  `0x0F` report).
- `beepLevelMax`: Ultra `3` (00..03), Mini `5` (00..05).
- `commandNotes`: per-command firmware/mode caveats from both official tables.
- `requiresBond: false` on both; no OS bonding/pairing is documented or used.

Both models share the same GATT profile (16-bit UUIDs expand with the standard
base `0000xxxx-0000-1000-8000-00805f9b34fb`):

| Role | 16-bit UUID | Full UUID |
| --- | --- | --- |
| Service | `0x0FFE` | `00000ffe-0000-1000-8000-00805f9b34fb` |
| Weight/notification characteristic | `0xFF11` | `0000ff11-0000-1000-8000-00805f9b34fb` |
| Command characteristic | `0xFF12` | `0000ff12-0000-1000-8000-00805f9b34fb` |

## Protocol summary

All notification frames are 20 bytes:

```text
[0] = 0x03      header
[1] = type      0x0B / 0x0C / 0x0D / 0x0F / other
[2..18]         type-specific payload
[19]            XOR checksum of bytes 0..18
```

Command frames are 6 bytes:

```text
[0] = 0x03
[1] = 0x0A
[2] = command
[3] = data1
[4] = data2
[5] = XOR of bytes 0..4
```

GATT notifications preserve packet boundaries, so each callback carries one
complete 20-byte notification. Wrong lengths, wrong headers, and bad XOR
checksums are rejected and reported as error events. The 20-byte notifications
fit the default ATT MTU 23. Initialization accepts either the `0x0B`
measurement stream or an Ultra `0x0C` firmware reply as protocol evidence.

### Notification packet types (`0xFF11`)

- **`0x0B` measurement (Ultra and Mini)**: timer milliseconds (unsigned 24-bit
  BE), raw unit flag (byte 5; documented Ultra values `0x01` g, `0x02` oz; Mini
  documents grams only even though the shared layout keeps the flag), weight
  sign (`+`/`-` ASCII), weight magnitude * 100 (unsigned 24-bit BE), flow sign,
  flow rate * 100 (unsigned 16-bit BE), battery percentage (validated 0..100),
  standby minutes * 10 (unsigned 16-bit BE), buzzer gear, flow-smoothing
  switch, reserved byte. The official documentation states the weight value is
  always in grams regardless of the unit byte; the driver therefore exposes
  `weightGrams` and `weightRaw` (signed hundredths of a gram) without unit
  conversion and keeps `unitRaw` / `unit`. Signed flow is exposed as `flowRaw`
  (signed hundredths g/s) and `flowGramsPerSecond`. Tenths/hundredths are never
  silently rounded.
- **`0x0C` firmware version response (Ultra only)** to command `0x0A`: raw
  unsigned 16-bit version in bytes 2..3 BE, exposed as `versionRaw`,
  `versionHigh`, and `versionLow`. No major/minor/patch mapping is invented.
- **`0x0D` automatic-mode event (Ultra only)** (beta 3.2.4+ / release 4.0.0+):
  state byte (`0` stopped, `1` started, `2` ready, `3` exit ready, `4` exit
  done; values above 4 rejected), timer milliseconds, signed weight, and signed
  result (average flow rate in timing mode or ratio result in ratio mode, *
  100). Exposed as an `autoMode` response with numeric `stateCode`, string
  `state` (`stopped`, `started`, `ready`, `exitReady`, `exitDone`), signed
  weight and result. `autoModeTimerAction(state)` maps `started` to `'start'`
  and `stopped` to `'stop'`. It is emitted as a parsed response event, never as
  a weight measurement; the `0x0B` stream remains the measurement source.
- **`0x0F` powder weight (Ultra only)**: signed weight * 100 (grams) in bytes
  3..5 BE. Exposed as a `powderWeight` response. Note this reporting packet
  uses * 100, while command `0x0D` encodes grams * 10.
- **Mini treatment of Ultra-only valid frames**: Mini documents only `0x0B`
  notifications. On Mini, valid `0x0C`, `0x0D`, and `0x0F` frames (even with
  otherwise invalid Ultra state bytes) are exposed as `unknown` responses and
  never parsed into firmware/auto/powder state or measurements, so weight
  measurements are never corrupted.
- **Other valid-typed frames**: exposed as an `unknown` response with copies of
  the payload/frame; they are never misparsed as weight.

### Commands (`0xFF12`)

The protocols document no command ACK. Mutation commands are confirmed only by
native GATT write completion (`confirmation: 'transport'`). An explicit firmware
query (Ultra only, firmware release V3.0.4+) waits for a matching valid `0x0C`
reply (`confirmation: 'protocol'`). Initialization sends the Ultra query only as
a best-effort probe: its reply is optional, and the first valid `0x0B` measurement
is the fallback identification evidence.

| Code | Method | Models | Data1 | Data2 | Notes |
| --- | --- | --- | --- | --- | --- |
| `0x01` | `tare()` | both | `00` | `00` | Mode/firmware-dependent availability |
| `0x02` | `setBeepLevel()` | both | `00` | level | Ultra: 00..03 (release 4.0.0+); Mini: 00..05 |
| `0x03` | `setAutoOffMinutes(5..30)` | both | `00` | minutes | Integer minutes |
| `0x04` | `startTimer()` | both | `00` | `00` | Mini only when timing timer is reset; never starts automatic extraction |
| `0x05` | `pauseTimer()` / `stopTimer()` | both | `00` | `00` | Stops the scale timer only; Mini V1.0.2+ can end automatic extraction |
| `0x06` | `resetTimer()` | both | `00` | `00` | Mini timing-mode when stopped; ignored while running/automatic |
| `0x07` | `tareAndStartTimer()` | both | `00` | `00` | Firmware-dependent automatic-mode behavior (see profile notes) |
| `0x08` | `setFlowSmoothing(boolean)` | both | `00`/`01` | `00` | Flag in Data1 per both vendor documents; see the caveat below |
| `0x0A` | `getFirmwareVersion()` | Ultra only | `00` | `00` | Waits for `0x0C`; protocol confirmation; rejects clearly on Mini. Firmware release V3.0.4+; initialization's probe is optional and non-fatal |
| `0x0D` | `setPowderWeight(grams)` | Ultra only | high byte | low byte | Valid 0.1–999.9 g as grams * 10 uint16 BE; rejects clearly on Mini |
| `0x15` | `requestShutdown()` / `powerOff()` | both | `00` | `00` | Firmware caveats below; terminal write then disconnect |
| `0x25` | `resetAutoOffCountdown()` | both | `00` | `00` | Firmware caveats below; does not change configured duration |

`setBeepLevel` validates the model range through `profile().beepLevelMax`:
Ultra accepts 0..3 and Mini accepts 0..5. The Mini documentation says devices
clamp values above 5; this driver validates and rejects values outside 0..5
rather than silently clamping. Argument validation throws/rejects with
`TypeError` for wrong types and `RangeError` for out-of-range or non-integer
values before anything is written. `requestShutdown()` marks the driver
not-ready during the write and disconnects after native write completion.
Firmware availability and the Ultra "not while charging" rule are host
responsibilities because the notification protocol does not expose a charging
flag or a semantic firmware version mapping.

#### Flow smoothing argument position caveat

Both vendor documents place the on/off flag in Data1 (`03 0A 08 00/01 00 XOR`),
which this driver follows. A community write-up that recovered additional Ultra
commands from the BOOKOO N app
(<https://russo.nyc/bookoo-themis-ultra-bluetooth-protocol/>) lists the same
command as `03 0A 08 00 ENABLED XOR` (flag in Data2). The sources conflict and
this has not been checked on hardware. Confirm it by calling
`setFlowSmoothing(true)` and watching the flow-smoothing flag byte in the
`0x0B` notification before relying on this command.

#### Shutdown and auto-off countdown firmware caveats

- `0x15` shutdown: Ultra release V4.0.0+ (not while charging). Mini public
  release V1.4.3+; Mini V1.4.2 used opcode `0x11`, and older releases or beta
  V1.5.0.0806 are not supported.
- `0x25` reset auto-off countdown: Ultra release V4.0.1+. Mini public release
  V1.4.3+; Mini V1.4.2 used opcode `0x12`, and older releases are not supported.
- Because Mini has no documented firmware query, this driver always sends only
  `0x15` and `0x25` and does not auto-select the older Mini `0x11`/`0x12`
  opcodes. Hosts targeting Mini V1.4.2 must gate those calls themselves.

#### Deliberately omitted commands

Firmware-dependent mode switching (`0x0C`), automatic-stop configuration
(`0x0B`), ready control (`0x18`), calibration (`0x09`), ESP Auto, and the older
Mini `0x11`/`0x12` firmware-specific opcodes are intentionally outside this
driver. Their parameter formats and effects differ by firmware release, and
Mini has no documented firmware query for selecting variants. Hosts needing
those controls should implement explicit firmware-aware layers.

## Discovery

`identifyAdvertisement(name, serviceUUIDs?)` returns a single `DiscoveryHint`
with the appropriate model and never claims a model from service `0x0FFE`
alone:

- Ultra names with the Ultra `U` marker: `BOOKOO_SC U <serial>` and
  `BOOKOO_SC_U_<serial>` map to `BOOKOO_THEMIS_ULTRA`.
- Mini names without the `U` marker: `BOOKOO_SC <serial>` (and underscore
  delimiter `BOOKOO_SC_<serial>`) map to `BOOKOO_THEMIS_MINI`.
- Serial length is accepted as a non-empty alphanumeric/hyphen suffix because
  field reports show four-, three-, and six-character serials (for example
  `BOOKOO_SC 715097` and `BOOKOO_SC_U_XXX`); an incomplete marker such as
  `BOOKOO_SC_U` is not claimed.
- Matching is case-insensitive and tolerates the reported missing-leading-B
  form (`OOKOO_SC ...`) only when it still matches the corresponding Ultra or
  Mini pattern.
- Mini names are never classified as Ultra and vice versa; bare service
  advertisement is insufficient.

## Driver lifecycle and queue

```ts
import { BookooDriver } from '@espr/bookoo-ble';

const driver = new BookooDriver(nativeTransport, 'BOOKOO_THEMIS_ULTRA');
const unsubscribe = driver.onEvent((event) => {
  if (event.type === 'measurement') {
    console.log(event.sample.weightGrams, event.sample.receivedAtMonotonicMs);
  }
  if (event.type === 'response' && event.response.kind === 'autoMode') {
    console.log(event.response.state, event.response.weightGrams);
  }
});
await driver.connect();
await driver.initialize({
  onIdentified: () => {
    // Protocol evidence was verified; UI can leave the connecting state.
  },
});
await driver.tare();
await driver.startTimer();
unsubscribe();
await driver.disconnect();
```

Constructor overloads: `new BookooDriver(transport, model, options?)` is
recommended for both models. The previous options-only form
`new BookooDriver(transport, options?)` remains supported and defaults to
`BOOKOO_THEMIS_ULTRA`. If `transport.model` is present, it must match the
driver's model or the constructor throws a mismatch error.

- `connect()` opens the transport, resets session state, records no stale
  evidence, registers exactly one notification subscription, and emits
  `{ type: 'connection', connected: true }`.
- **`initialize()`** accepts two protocol evidence forms. Ultra sends a
  best-effort firmware query (`0x0A`); a matching valid `0x0C` reply populates
  `firmwareVersion` and satisfies evidence. Both models also satisfy evidence
  with the first valid `0x0B` measurement frame within `timeoutMs`. A valid
  evidence frame received between `connect()` and `initialize()` is remembered
  and satisfies initialization immediately. Malformed frames emit error events
  and never count as evidence; on Mini, Ultra-only frames are parsed as
  `unknown` and do not count. Once evidence is verified it calls `onIdentified`,
  then marks the driver ready (`{ type: 'ready', ready: true }`). If the scale
  ignores `0x0A`, the probe times out silently without invalidating the session,
  and any subsequent command supersedes it immediately. Only receiving no
  usable evidence at all within `timeoutMs` fails with `CommandTimeoutError`
  and invalidates the session.
- Measurements may arrive while either model initializes and are published
  normally with monotonic receive timestamps; mutation controls remain gated
  until ready.
- `disconnect()` invalidates the session, rejects active/queued commands and
  any Mini evidence wait with `DisconnectedError`, closes the transport, and
  emits ready/connection false events. Generation checks ensure late callbacks
  or failures from an old session never mutate a new one.
- Commands are serialized FIFO. Writes respect `minWriteGapMs` (default 100 ms,
  configurable including `0`) and mutations are never replayed automatically.
  `timeoutMs` defaults to 5000 ms and covers native write completion,
  measurement-evidence waiting, and explicit firmware-query waiting. A timeout
  or native transport failure invalidates the session, except the optional
  initialization probe timeout, which is silent and non-fatal; reconnect and
  initialize rather than replaying commands. `timeoutMs`, `minWriteGapMs`,
  `clock`, and monotonic `now` are injectable for deterministic tests.
- Mutations require `isReady` and return `{ command, confirmation: 'transport' }`.
  `getFirmwareVersion()` and `setPowderWeight()` reject clearly on Mini as
  Ultra-only operations; `getFirmwareVersion()` does not require ready on Ultra
  and returns `{ command, confirmation: 'protocol', response }`.
- `DriverEvent` is a union of `connection`, `ready`, `measurement`, `response`,
  `tx`, and `error`. Malformed notifications emit `error` events without
  corrupting the last measurement or killing a healthy link, except protocol
  failures such as a malformed firmware response during an active explicit
  (non-optional) Ultra firmware query, which invalidates the session. Snapshot getters (`sample`,
  `firmwareVersion`) return copies and do not leak mutable internal state.

## Native transport integration

Supply a `BleTransport` whose `open()` resolves only after GATT discovery and
notification readiness are complete. The core package has no native BLE
dependency. One connection owner per device is required; do not connect a native
transport and another adapter to the same device simultaneously. Both models
share the same GATT profile.

The optional `@espr/bookoo-ble/ble-plx` export provides a GATT-only
`PlxTransport` adapter for hosts that already own a `react-native-ble-plx`
manager, plus `scanBookoo()`, which filters scan results with
`identifyAdvertisement` and returns the detected `BOOKOO_THEMIS_ULTRA` or
`BOOKOO_THEMIS_MINI` hint. `PlxOptions.model` is an optional model assertion
exposed as `transport.model` for driver/transport mismatch validation. The
adapter validates the documented GATT profile, requires one notification
subscription, selects `withResponse` when supported (`auto` write mode)
otherwise `withoutResponse`, validates the negotiated ATT payload (default MTU
23 permits 20 bytes), snapshots write buffers, and cleans up subscriptions and
its own device connection. It does not implement OS pairing/bonding (none is
documented) or scan negotiation for multiple devices.

## Checks

```sh
npm ci --legacy-peer-deps
npm test
npm run check
npm run lint
npm run build
```

Tests use fake transports and injected clocks to cover both models: exact
command bytes and XOR vectors, Mini command gating and beep ranges, all packet
types on Ultra, Mini unknown handling of Ultra-only frames, signed/negative
values, unit flags, battery bounds, malformed frames, Ultra and Mini
initialization from `0x0B` measurement evidence or an Ultra `0x0C` reply
including the connect-to-initialize race and timeout/malformed-only failure,
optional probe timeout/cancellation, explicit Ultra firmware query timeout and
reply parsing, ready gating, queue pacing, transport-only versus protocol
confirmation, disconnect/late-callback isolation, automatic-mode responses,
discovery classification, and the optional `ble-plx` adapter. They do not
represent recorded hardware sessions; physical pairing, firmware acceptance,
write timing, Ultra charging/shutdown behavior, and Mini firmware-version
opcode differences still require hardware validation.

## Physical-device verification checklist

The following items cannot be settled from documentation or fake transports
and must be checked on real Ultra and Mini hardware before relying on them.

### 1. Flow smoothing argument position (`0x08`)

The vendor documents place the on/off flag in Data1
(`03 0A 08 00/01 00 XOR`), which this driver sends. A community write-up
recovered from the BOOKOO N app lists `03 0A 08 00 ENABLED XOR` instead (flag
in Data2). Only one format can be correct on a given firmware release.

- Connect an Ultra or Mini, read the smoothing flag in `0x0B` notifications,
  toggle smoothing on the scale itself to confirm which byte changes, then call
  `setFlowSmoothing(true)` and `setFlowSmoothing(false)`.
- If the notification flag does not change but the scale's own toggle does,
  try sending the flag in Data2 and update `commands.ts` and the vendor-doc
  note above.

### 2. Out-of-spec notification bytes (battery and sign)

The driver currently rejects `0x0B` frames whose battery byte is above 100 or
whose sign byte is not `+` (`0x2B`) or `-` (`0x2D`). A rejected frame emits an
`error` event, is not published as a measurement, leaves the last valid sample
in place, and keeps the link connected.

- Log raw `0x0B` frames and error events on real hardware while charging, under
  overload, and with negative weights (tare/cup removal).
- Confirm whether any firmware release emits a battery value above 100 or a
  different sign encoding. If it does, relax or adapt the validation in
  `responses.ts` and update the tests. If not, keep the strict checks.

### 3. Firmware-gated behavior and lifecycle

These documented behaviors depend on firmware release or physical state that
the BLE protocol does not expose; verify on each model/firmware under test:

- Ultra and Mini `initialize()` succeed when a valid `0x0B` arrives within
  `timeoutMs`, including on Ultra firmware that ignores the best-effort `0x0A`
  probe. On firmware that answers `0x0A`, an explicit `getFirmwareVersion()`
  (or the startup probe) returns `0x0C` and maps the raw high/low bytes as
  expected; Mini has no query.
- Ultra `0x0C`/`0x0D`/`0x0F` notifications are emitted and parsed correctly;
  Mini emits none of them and they are treated as `unknown`.
- Ultra `setPowderWeight()` (`0x0D` grams * 10) and the resulting `0x0F` report
  (grams * 100) agree with the scale display.
- Mini `setBeepLevel()` accepts 0..5, Ultra accepts 0..3, and the device
  accepts the documented command ranges.
- `requestShutdown()` (`0x15`) succeeds only on supported firmware (Ultra
  V4.0.0+ not while charging; Mini public V1.4.3+), and
  `resetAutoOffCountdown()` (`0x25`) is supported only where documented.
  Charging state is not exposed, so hosts must gate shutdown themselves; test
  this path explicitly.
- Tare, timer start/stop/reset, and `tareAndStartTimer()` behave as documented
  in the modes supported by each firmware; no automatic retry is performed.
- Write pacing (`minWriteGapMs`, default 100 ms) is accepted by the hardware
  without dropped or coalesced commands; adjust the option if needed.
