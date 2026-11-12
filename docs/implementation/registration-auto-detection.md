# Registration diagnostics and automatic connection

## Report and reproduction

A physical PCM registration displayed a timeout despite a nearby, responding machine. The Android SM-S911N development build reproduced the failure through the registration UI and a driver-boundary trace. No extraction, heating or temperature-setting commands were issued during diagnosis.

The captured temperature-settings frame was `7e 00 08 90 15 64 cc c5`: minimum 100°F, maximum 204°F, preset 197°F. The parser had reversed the first two fields, rejected the valid reply as invalid bounds, and eventually reported a timeout. A captured-frame driver regression reproduced that exact timeout before the parser correction. Original `_onGetTempSetting` assembly confirms byte zero populates the minimum field and byte one the maximum.

After this correction, initialization reached live-status retrieval but received no status reply. Changing only clock synchronization made the physical connection succeed. The original app also calls `setTime` before requesting live data. Mobile initialization now enables clock synchronization; it does not issue start/temperature/appointment mutations. The physical device reports project `PCM03SMAXP` and hardware/firmware `0.0.2`; the project is retained exactly as an additional PCM profile.

## Model detection

The user requested removal of manual model selection for both categories. Advertisements choose a protocol family and connection profile only. New PCM registrations adopt a recognized device-information project; modern scale registrations adopt the queried model, overriding advertisement model hints. TES08 continues strict standard-information verification. Unknown projects/models and bootloader advertisements cannot be registered. A bare FFF0 service does not establish a device family.

Saved registrations retain identity verification on reconnect. The UI shows a single connect/register action and displays the verified model afterward. It never presents a model radio picker. Decoder CRC-policy changes preserve partial notification frames.

## Automatic connection

On app mount, foreground return and Bluetooth availability, the session connects the last selected registered machine and scale, one per category. Older records with no selection use their first registered category record. Concurrent resume requests share one restoration run. Controls remain gated until fresh initialization succeeds.

Link loss schedules at most three retries with 2/4/8-second delays; unavailable Bluetooth does not trigger native opens. Reconnection synchronizes the PCM clock and reads current state, but does not replay operation starts, target temperatures, extraction settings or appointments. An active/uncertain operation still prevents switching to different equipment while permitting the same selected equipment to recover. Timers are cancelled when the session is disposed. This does not establish background-execution or force-quit guarantees.

## Verification

Regression seams are the real drivers over fake transports, the public equipment session, and the registration screen. They cover the captured temperature frame, clock-gated firmware status, automatic machine/scale identification, unknown-model rejection, fragment preservation during model detection, selected-only restoration, and recovery without replaying start commands. Physical verification and final check results are recorded after cleanup.

### Final validation — 2026-11-12

- Physical SM-S911N: the PCM timeout reproduced before the fix; registration and live temperature succeeded after the temperature-order and clock-sequence corrections.
- Cold application launch initiated saved-device connection without a model selection. After the user powered on both devices, the uninstrumented session reported `PCM03SMAXP: ready` (31°C) and `DOT: ready` (0g) simultaneously. No start/heating/temperature-setting commands were used in this verification.
- Temporary runtime probes were restored and removed; the final connected session had no diagnostic prototype overrides.
- `npm test`: 127 passed (HappyGo 36, Black Mirror 42, mobile 49).
- Workspace typechecks, app TypeScript/Kotlin/Swift lint, and both driver Biome checks passed.
- Android and iOS Hermes exports succeeded. Native transport source and API were unchanged in this follow-up; physical iOS behavior remains unverified.

### Review follow-up

Independent reviews used baseline `f6e4050`. Standards found no material rule or heuristic findings. Spec found two P2 retry-coordination problems: a shared timer exceeded individual retry budgets when both devices failed, and busy/scanning guards could discard pending recovery. Per-device timers now target only their own device, count actual attempts, retain deferred work without consuming an attempt, and schedule failures even when native disconnect events are absent. Regression tests reproduced both failures before the correction and pass afterward. Follow-up Standards and Spec reviews reported zero remaining actionable findings.

After the final retry correction, a read-only check still showed both physical devices ready together with idle machine state. The complete suite and both platform Hermes exports were rerun successfully.

### Cold-start query recovery — 2026-11-12

Repeated physical cold launches with the PCM03SMAXP machine showed that Android CCCD registration and MTU negotiation succeeded, and the native write returned success, but a query response could arrive about 1.1 s later or be dropped. The driver treated the first missing reply as a session failure after the 5 s command timeout, so a single delayed notification ended the connection even though notifications were working.

The driver now keeps the pending response active while resending the same idempotent query. A late reply from an earlier attempt completes the command instead of falling into a gap between attempts. PCM initialization also uses the original app's 40 ms spacing between queries. The app configures three query attempts with a 1.5 s response wait; mutations still have one attempt and are never replayed. Native Android notification and CCCD registration are unchanged; the MTU request is now parameterized per device (see below).

- Physical SM-S911N, spaced cold launches: `PCM03SMAXP: ready` in 6 of 6 helper trials with the final build. The helper disconnected existing links and called `resume()`, so these measured the reconnect path. Later first-attempt-only trials with a direct dev-client launch confirmed the resend recovery but also exposed a separate native link failure on some fast relaunches (see the MTU section).
- `npm test`: 130 passed (HappyGo 39, Black Mirror 42, mobile 49). The mobile suite was run with `--no-watchman` because the Orca Watchman socket path exceeded the platform limit; the failure was environmental.
- HappyGo and mobile typechecks passed. Driver regression tests cover a late reply during the resend delay, recovery after a dropped reply, and no replay of mutating commands.
- The scale was unavailable during the final cold-launch trials, so simultaneous scale recovery was not re-verified. The machine path is the one that reproduced the failure.

### Per-device MTU — 2026-11-12

Android link setup now receives `mtu` and `settleMs` from the app instead of using one hardcoded value:

| Device family | MTU request | Settle after MTU/CCCD |
|---|---:|---:|
| HappyGo PCM (`PCM03*`) | 210 | 300 ms |
| Black Mirror scales (DOT/BASIC3/ESPRO/OLD_DOUBLE) | 247 | 0 ms |

The values come from the original apps: HappyGo calls `requestMtu(210)` and then waits 300 ms; the Black Mirror Android stack negotiates 247. iOS ignores the option because CoreBluetooth negotiates MTU itself.

The original HappyGo PCM source calls `startListenNormalNotify()` before `requestMtu(210)`. On the physical SM-S911N stack, that order was tested both directly and with a second CCCD registration after MTU. In several cold trials the first `deviceInfo` query then received no notification at all, even after three resends. Keeping MTU before CCCD with the original 210 request and 300 ms settle avoided that specific failure.

A separate fast-relaunch failure remains at the native link layer: when the app is force-stopped and relaunched immediately, the native connect can fail with `status=133` or the previous process's BLE link can leave the notification path dead for the first session. Waiting 6 s after force-stop before launching gave 5 of 5 first-attempt successes. This is not an MTU-value issue.

To keep that failure from surfacing as a failed first attempt, an initial connection now retries once after 2 s while the device remains `connecting`. The retry re-runs `connect()` and initialization only; operation, temperature, appointment and extraction commands are never replayed. Link-loss reconnects keep their existing per-device retry budget. Physical fast-relaunch trials showed the first link closing after its query timeout, the retry connecting, and the machine reaching ready without a failed state.
