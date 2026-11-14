# Mobile delivery through T12

The T numbers are the implementation slices agreed in the planning conversation, not GitHub issue numbers. The canonical parent is [GitHub #1](https://github.com/woung717/espr/issues/1). T06 was removed from the agreed scope.

| Slice | Delivered behavior |
| --- | --- |
| T01–T05 | Ignite app, PCM registration/status, modern scale registration/native pairing/weight |
| T07 — Brew with legacy dual-sensor scales | TES08 discovery, model verification through 180A reads, sensor choice, grams, tare and timer commands |
| T08 — Manage saved machines and scales | Multiple saved records, one connection per category, explicit selection, independent category switching, confirmed unregister |
| T09 — Set machine temperatures and manage presets | Response-derived bounds, target readback, Celsius/Fahrenheit, persistent named presets |
| T10 — Start and confirm PCM operations | Heated extraction, hot water, extraction, status-confirmed start/stop, persistent uncertainty lock and recovery |
| T11 — Configure PCM extraction parameters | Pressure, soaking, standstill and response-dependent extraction setting with bounds and readback |
| T12 — Schedule machine operations and synchronize clocks | Mode/time/silent/alarm/four sounds/enable, local clock sync, appointment readback |

## Existing fixes inspected at the start

The starting commit was `26bcc63`. It includes the React Native Gradle plugin Foojay resolver patch (0.5.0 to 1.0.0), original-app scale receive CRC policy, Android MTU negotiation before CCCD, a single resend for unanswered scale queries, registration grouping and live-weight render reductions. The patch is maintained through `patch-package` and the app postinstall script.

## Implementation boundaries

All wire commands, decoding, model checks, and protocol queues remain in `apps/drivers/`. Native code accepts the driver's GATT profile and handles OS callbacks, pairing, characteristic reads, writes and notifications. Native code does not parse device protocols. Legacy opening waits for its information-characteristic discovery as well as indication readiness on iOS.

PCM operation status is distinct from command transport completion. A failed or uncertain start/stop leaves equipment changes blocked. Persisted running/uncertain sessions reopen with direct-device-check guidance. Only a fresh standby/completion report releases the lock. Recovery never replays a start, temperature write, or appointment. A subsequent user-requested update adds automatic connection of saved selections on launch, foreground return and Bluetooth availability, plus bounded reconnect attempts. See the registration follow-up record.

TES08 weight comes from the selected driver-normalized sensor. Upper weight is clamped by the existing driver. No sensor is selected implicitly. TES08 reports no timer value, so its display explicitly identifies an app-derived monotonic timer. Legacy tare/timer commands have transport completion only; they cannot prove execution at the device. The app timer is cleared when its connection ends.

## Original presentation evidence

The local original-app disassembly of `_DeviceSetPageState` shows pressure labels Low/Medium/High; values 0–2 map directly, otherwise the range is split into thirds. `_getWidgetList` displays the unscaled integer; extraction uses scale ten and writes `minimum + index * 10`. No physical pressure/time unit is added to these settings. `_PcmReservePageState` lists Ding dong, Di di, Bu gu and Bi bi in that order, plus silent/alarm choices. This record captures the resolved presentation rules without copying the ignored analysis artifacts into the repository.

## Verification and limits

Targeted session and screen tests use real driver packages over a fake native transport. Android debug assembly succeeds in the configured local SDK environment. TypeScript and native formatting/type checks are run for the final change. The final results are recorded below.

Physical PCM/TES08/modern-scale command behavior and iOS app compilation/signing still require the corresponding hardware and Xcode environment. Device/firmware compatibility is not established by fake transport tests. History/export, modern scale settings/workflows, background execution/notification stop and the final hardware matrix belong to T13–T23.

### Final checks — 2026-11-12

- `npm run typecheck`: passed for both drivers and the app.
- `npm test`: 117 passed (HappyGo 35, Black Mirror 41, mobile 41).
- `npm run lint` and mobile `format:check`: passed for TypeScript, Kotlin and Swift.
- Mobile `typecheck:swift`: passed against macOS CoreBluetooth.
- `expo export --platform android --platform ios`: both Hermes bundles exported.
- `./gradlew app:assembleDebug -x lint -x test --console=plain`: passed with Gradle 9.0.0; the original resolver failure did not recur. Kotlin lint and application tests ran separately as listed above.
- `git diff --check`: passed.

### Review

Two independent Standards and Spec reviews used fixed baseline `26bcc63`. Standards identified two maintainability heuristics: repeated PCM state classification and unrelated settings-form state in one component. These were addressed through shared state classification and separate temperature, extraction and appointment forms. Spec identified one P2 selection-persistence error after restart; category selections now save atomically and a regression test reproduces the case. A further sensor-preference failure regression ensures failed persistence cannot change the live sensor source. Follow-up reviews reported zero remaining actionable findings on both axes.

The full test run also exposed clock-mock leakage between tests. The timer test now restores the original clock in `finally`; the subsequent complete suite passes.

### Timer reset feedback — 2026-11-13

Tapping an active scale timer now displays zero immediately while the existing stop-then-reset command sequence completes. Previously, the display used reported device time throughout both acknowledgements, making a successful tap appear unresponsive. A held-response screen test reproduced that delay before the change. The local pending display also masks in-flight time samples and disables further timer actions. Success uses the updated session value; failure restores the latest reported time and the existing error feedback. A failed stop does not send reset. Driver pacing and command ordering remain unchanged. All 38 screen tests, mobile TypeScript compilation, ESLint, formatting, and diff checks passed.
