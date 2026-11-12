# TIMEMORE Black Mirror BLE Driver

An independent TypeScript implementation based on static analysis of TIMEMORE 2.6.0. The package owns model-specific protocol encoding/decoding, CRC validation, units, measurements, and command queues. Native builds and actual device compatibility remain unverified.

| Model | Firmware identity | Protocol coverage |
| --- | --- | --- |
| OLD_DOUBLE | TES08 | Indications, dual weights, tare, timer, name/sound, standard device information |
| DOT | TES017 | CRC frames, weight/flow/time, tare/timer, units, modes, powder weight, settings |
| BASIC3 | TES016 | Modern common controls and sound query/settings |
| ESPRO | TES015 | Modern controls, saturation, brightness |

The app registers DOT, BASIC3, ESPRO and legacy TES08 scales.

## Native readiness and bonding

OS bonding is implemented by the host native layer, not this driver. There is no TypeScript bonding callback or bonding timer in the package.

Supply a `BleTransport` whose `open()` resolves only when its native connection and notification path are ready. For modern Android scales, Kotlin verifies existing bond state or requests and awaits the system bond, including rejection and timeout. Swift uses CoreBluetooth's protected-GATT/system-pairing flow on iOS. Initialization then verifies the scale identity and unit through actual protocol responses.

The app must use one connection owner per device. Do not create an additional GATT connection solely for pairing. The optional `ble-plx` export performs only GATT transport; hosts using it must arrange OS pairing outside the driver. The integrated app injects its own native transport instead.

## Checks

```sh
npm ci --legacy-peer-deps
npm test
npm run check
npm run lint
```

## Native transport integration

```ts
import { BlackMirrorDriver } from '@espr/blackmirror-ble';

const driver = new BlackMirrorDriver(nativeTransport, 'BASIC3');
const unsubscribe = driver.onEvent((event) => {
  if (event.type === 'measurement') {
    console.log(event.sample.weightGrams, event.sample.receivedAtMonotonicMs);
  }
});
await driver.connect();
await driver.initialize();
// Invoke these only for the corresponding user controls.
await driver.tare();
await driver.startTimer();
await driver.pauseTimer();
unsubscribe();
await driver.disconnect();
```

## Capabilities

- Initialization verifies model identity and reads unit, battery, timer, mode, and precision. With `detectModel: true`, modern initialization adopts the queried model over the advertisement hint, including its receive CRC policy, without discarding buffered notification fragments. The app uses this mode for new registrations instead of presenting a model picker. Legacy initialization reads standard manufacturer/model/serial/firmware characteristics and confirms TES08.
- Tare and timer start/pause/reset are separate from coffee-machine operation. Scale timer pause never stops the machine.
- Modern settings cover model-supported name, sound, unit, precision, standby, sensitivity, ratio, powder weight/control, mode/stage, and power-off. ESPRO adds saturation and brightness.
- `setModeStage` is a low-level command. The host implements automatic brewing transitions and ESPRO source-mode restoration; they are not automatic driver behaviors.
- Legacy measurements preserve total/down/up sensor values. Choose `legacySensor` explicitly for normalized extraction weight; without it, `weightGrams` is null. Timer/flow reports are unavailable on the legacy protocol.

## Measurements and errors

Modern signed weight is BE32 and signed flow is BE16. Gram readings use /10 and ounce readings /100; normalized grams use 28.349523125 g/oz. Preserve raw units and overload flags. Unknown units produce null normalized measurements. Do not clamp negative weight to zero or infer overload meaning without evidence.

The driver uses monotonic receive timestamps. Device timer seconds do not replace receive timestamps. Unit changes clear previous samples and require readback. Old-session callbacks cannot populate a new session.

Frames validate length, support split/combined notifications, cap payloads at 1024 bytes, and expire incomplete packets. Receive-side CRC follows the original app per model: DOT skips the CRC check branch entirely, BASIC3/ESPRO log a mismatch and still parse the frame, and the strict codec default (used by tests and legacy paths) drops the frame. Transmitted frames always carry a valid codec CRC. Native write completion and matching operation/command responses are both required. Default command timeout is 5 s with a conservative 100 ms write interval. Timeout/native failure invalidates the session; reconnect and initialize rather than replaying commands.

Discovery uses manufacturer model codes. A shared FFF0 service alone cannot distinguish a scale from a machine. Coordinate one scan and keep device sessions independent. Legacy ACKs establish transport completion only, not confirmed physical changes.

Tests cover protocol vectors, all model paths, signed values and units, sensors, CRC recovery, command ordering, cancellation, late callbacks, GATT adapters, and scan identification using fake transports. Physical pairing, concurrent machine/scale connections, firmware behavior, and timing still require hardware validation.

OTA, factory reset, OS unpairing, application brewing state machines, and machine automatic stopping are outside this package.
