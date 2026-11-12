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
