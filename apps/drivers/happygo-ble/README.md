# HappyGo PCM BLE Driver

An independent TypeScript implementation based on static analysis of HappyGo 1.0.6. Supported machine profiles are PCM03, PCM03S, PCM03SPRO, and PCM03SMAX. Implementation coverage is not physical-device certification; native builds and real equipment behavior still require validation.

## Responsibilities

The package owns command encoding, response parsing, checksums, fragmentation, model capabilities, and the per-device command queue. The app supplies a `BleTransport` whose `open()` completes native BLE discovery, notification readiness, and any OS pairing. Android Kotlin and iOS Swift own OS connection and pairing behavior. Drivers do not implement bonding.

The core import does not load a native BLE library. The optional `ble-plx` export remains a GATT adapter for hosts that already manage OS readiness. Do not connect the app's native transport and another adapter to the same device simultaneously.

## Checks

```sh
npm ci --legacy-peer-deps
npm test
npm run check
npm run lint
```

## Native transport integration

```ts
import { HappyGoDriver } from '@espr/happygo-ble';

// nativeTransport implements open, close, write, and subscribe.
const driver = new HappyGoDriver(nativeTransport, 'PCM03SMAX');
const unsubscribe = driver.onEvent((event) => {
  if (event.type === 'response' && event.response.kind === 'status') {
    console.log(event.response.temperature, event.response.state);
  }
});
await driver.connect();
await driver.initialize();
// Invoke mutations only from the corresponding user action.
await driver.setTemperature(60, 'celsius');
await driver.setWork(true, 'hotExtraction');
await driver.setWork(false, 'hotExtraction');
unsubscribe();
await driver.disconnect();
```

## Device behavior and API

- `connect`, `disconnect`, and `initialize` establish a fresh device session. Initialization reads information, temperature limits, work parameters, status, appointments, and today's counts. Clock synchronization is optional in the standalone driver; the mobile app enables it because observed PCM firmware does not emit live status until its clock is synchronized. Pass `detectModel: true` to initialization to adopt the verified project profile rather than requiring a user-supplied model. The observed `PCM03SMAXP` project is preserved as its own identifier, not guessed as another model.
- `getDeviceInfo` reports hardware/firmware versions, raw project information, and a recognized model when available. Bootloader advertisements are not normal machine connections.
- `getDeviceState` and status events expose current Celsius temperature, battery, charging, operating state, and device errors. Status preserves raw `batteryValue`; the full-charge flag forces normalized `batteryPercent` to 100; otherwise it is the reported estimate bounded to 0–100.
- `setTemperature` accepts Celsius or Fahrenheit; settings use rounded integer Fahrenheit on the wire. Bounds come from `getTemperatureSettings`, queried before setting when necessary. Its response is `[minF, maxF, presetF]`, confirmed against a physical PCM response; the first two bytes must not be reversed. Like the original app, Celsius bounds are rounded to whole degrees: the physical 204°F maximum is selectable as 96°C and encodes back to 205°F.
- `setWork` requires a PCM mode: `hotExtraction`, `hotWater`, or `onlyExtraction`. Immediate work uses the original `WorkMode` indices: hot extraction 1, hot water 0, extraction only 2. These differ from appointment `PcmMode` indices (0, 1, 2). Stop with the same mode used to start.
- `getWorkParameters` and `setWorkParameters` cover pressure selection, soaking, standstill, and optional extraction values. Detect the three- or four-byte settings variant from responses, not PRO/MAX names. Values are wire values; do not invent bar or time units. Writes validate response-provided limits and read back settings.
- `getAppointment`, `setAppointment`, and `syncTime` support original device scheduling. Appointments contain mode 0–2, hour, minute, silent/alarm behavior, beep index, and enabled state.
- `getTodayCups` and `getHistory` expose device counts. Preserve the raw two-byte history header and day offsets.
- `clearHistory` and `resetSettings` are explicit destructive commands and are never automatic initialization actions.

## Queue and failure contract

Wait for both native write completion and the complete matching response. An uninterpreted ACK is not proof of physical success. Confirm settings and operating state separately.

Each device has one active command, a default 180 ms interval after the later of the preceding write or matching response (configurable down to 20 ms for controlled transports), and a default 5 s command timeout. Read-only queries and clock synchronization can be resent while the matching pending response stays active, so a late reply from an earlier attempt still completes the command. The mobile app initializes PCM devices with 40 ms query spacing and three query attempts with a 1.5 s response wait. Mutations are never replayed automatically, except the idempotent stop command: a missing stop receipt is retried twice at 180 ms, and the responsive link is kept so the caller can verify the reported state. Query timeout, native error, or disconnection otherwise rejects active/queued work and invalidates the session. Temperature setter receipts are the exception: after a successful native write, a missing receipt is verified with a distinct settings read before deciding whether the setting succeeded. No setter is replayed; a matching read confirms success, a mismatch rejects the change while retaining the responsive link, and a dead readback invalidates it. Temperature receipts must match the requested value, so stale receipts cannot confirm a different setting. Reconnect and initialize; do not replay operating or destructive commands.

RX framing is independent of notification boundaries. Validate lengths and checksums, keep command fragments separate, expire incomplete assemblies, and limit aggregate size. Normal commands fit the default ATT payload. Preserve platform device IDs rather than assuming MAC addresses on iOS.

Tests use independently reconstructed vectors and fake transport/native adapters. They cover all four models, stream corruption, fragmentation, settings bounds, queue timing, write/response ordering, cancellation, late callbacks, query resends, and dropped-response recovery. They are not recorded hardware sessions.

On 2026-11-12, physical SM-S911N cold launches against `PCM03SMAXP` reached ready in 6 of 6 spaced trials after the resend correction. The same machine previously timed out on some cold launches when a single dropped or delayed query ended the session. Native Android CCCD, MTU, and notification registration were unchanged in the final correction; the scale was unavailable during the last trials, so that hardware path was not re-verified.

OTA, accounts, host UI, OS pairing, background service policies, and automatic machine stopping are outside this package. The app specification defines which host features are in scope.

Rapid temperature writes on PCM03SMAXP physically lost a setter reply at the original 20 ms minimum, causing a command timeout and session invalidation. A controlled 180 ms interval completed 60 consecutive verified temperature changes without disconnection. The same default pacing applies to all PCM commands, including status, operation, scheduling and settings; mutations still have one attempt, except the idempotent stop command's two bounded receipt retries.

Later physical trials still observed occasional ignored writes even with pacing. A readback mismatch remains a failed setting and clears the app queue, while a responding link is retained. This does not guarantee that firmware accepts every write.
