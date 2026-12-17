# Registration diagnostics and automatic connection

## Report and reproduction

A physical PCM registration displayed a timeout despite a nearby, responding machine. The Android SM-S911N development build reproduced the failure through the registration UI and a driver-boundary trace. No extraction, heating or temperature-setting commands were issued during diagnosis.

The captured temperature-settings frame was `7e 00 08 90 15 64 cc c5`: minimum 100°F, maximum 204°F, preset 197°F. The parser had reversed the first two fields, rejected the valid reply as invalid bounds, and eventually reported a timeout. A captured-frame driver regression reproduced that exact timeout before the parser correction. Original `_onGetTempSetting` assembly confirms byte zero populates the minimum field and byte one the maximum.

After this correction, initialization reached live-status retrieval but received no status reply. Changing only clock synchronization made the physical connection succeed. The original app also calls `setTime` before requesting live data. Mobile initialization now enables clock synchronization; it does not issue start/temperature/appointment mutations. The physical device reports project `PCM03SMAXP` and hardware/firmware `0.0.2`; the project is retained exactly as an additional PCM profile.

## Model detection

The user requested removal of manual model selection for both categories. Advertisements choose a protocol family and connection profile only. New PCM registrations adopt a recognized device-information project; modern scale registrations adopt the queried model, overriding advertisement model hints. TES08 continues strict standard-information verification. BOOKOO advertisement names distinguish Themis Ultra from Mini and never claim a model from the bare `0x0FFE` service; both BOOKOO models initialize from the first valid `0x0B` measurement frame, and Ultra also accepts a `0x0C` reply to its best-effort `0x0A` firmware probe. That probe's timeout is silent and non-fatal (the query is firmware-gated, release V3.0.4+), and a subsequent command supersedes it. Unknown projects/models and bootloader advertisements cannot be registered. A bare FFF0 service does not establish a device family.

Felicita is the one protocol exception: advertised names are `FELICITA`, the GATT profile and 18-byte frames are shared, and no model query or verified model field exists for Arc/Parallel/Incline. The registration sheet therefore presents three explicit model choices for a Felicita candidate and requires a choice before connecting; the selected profile is stored and the first valid frame verifies protocol readiness. Other families keep the single connect/register action and never show a model picker. Saved registrations retain identity verification on reconnect. Decoder CRC-policy changes preserve partial notification frames.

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

The driver now keeps the pending response active while resending the same idempotent query. A late reply from an earlier attempt completes the command instead of falling into a gap between attempts. PCM initialization also uses the original app's 40 ms spacing between queries. The app configures three query attempts with a 1.5 s response wait; mutations still have one attempt, except the idempotent stop command, which gets two bounded 180 ms retries. Native Android notification and CCCD registration are unchanged; the MTU request is now parameterized per device (see below).

- Physical SM-S911N, spaced cold launches: `PCM03SMAXP: ready` in 6 of 6 helper trials with the final build. The helper disconnected existing links and called `resume()`, so these measured the reconnect path. Later first-attempt-only trials with a direct dev-client launch confirmed the resend recovery but also exposed a separate native link failure on some fast relaunches (see the MTU section).
- `npm test`: 130 passed (HappyGo 39, Black Mirror 42, mobile 49). The mobile suite was run with `--no-watchman` because the Orca Watchman socket path exceeded the platform limit; the failure was environmental.
- HappyGo and mobile typechecks passed. Driver regression tests cover a late reply during the resend delay, recovery after a dropped reply, no replay of start/settings mutations, and bounded stop retries.
- The scale was unavailable during the final cold-launch trials, so simultaneous scale recovery was not re-verified. The machine path is the one that reproduced the failure.

### Per-device MTU — 2026-11-12

Android link setup now receives `mtu` and `settleMs` from the app instead of using one hardcoded value:

| Device family | MTU request | Settle after MTU/CCCD |
|---|---:|---:|
| HappyGo PCM (`PCM03*`) | 210 | 300 ms |
| Black Mirror, BOOKOO, and Felicita scales | 247 | 0 ms |

Black Mirror modern scales still require the existing Android bond and iOS pairing-probe flow; TES08, BOOKOO, and Felicita open without bonding.

The values come from the original apps: HappyGo calls `requestMtu(210)` and then waits 300 ms; the Black Mirror Android stack negotiates 247. iOS ignores the option because CoreBluetooth negotiates MTU itself.

The original HappyGo PCM source calls `startListenNormalNotify()` before `requestMtu(210)`. On the physical SM-S911N stack, that order was tested both directly and with a second CCCD registration after MTU. In several cold trials the first `deviceInfo` query then received no notification at all, even after three resends. Keeping MTU before CCCD with the original 210 request and 300 ms settle avoided that specific failure.

A separate fast-relaunch failure remains at the native link layer: when the app is force-stopped and relaunched immediately, the native connect can fail with `status=133` or the previous process's BLE link can leave the notification path dead for the first session. Waiting 6 s after force-stop before launching gave 5 of 5 first-attempt successes. This is not an MTU-value issue.

To keep that failure from surfacing as a failed first attempt, an initial connection retries once after 2 s while the device remains `connecting`. The retry re-runs `connect()` and initialization only; operation, temperature, appointment and extraction commands are never replayed. Link-loss reconnects keep their existing per-device retry budget. When the initial retry also fails for a selected saved device, it hands off to the separate bounded auto-reconnect loop without changing the visible state or exposing an error; the loop adds up to three attempts (five attempts total). Reconnect attempts keep the current UI and suppress messages until the final failure, which then publishes the connection error. Physical fast-relaunch trials showed the first link closing after its query timeout, the retry connecting, and the machine reaching ready without a failed state.

### Registration modal — 2026-11-13

Missing-category add buttons now open a category-specific registration sheet above the home screen. Discovery, filtered candidates, automatic model identification, connection progress, and retry actions remain inside the modal instead of extending the home list. The sheet uses the app theme, rounded device rows, a Bluetooth heading, scrolling results, and safe-area spacing. Closing it stops discovery; a successful registration dismisses it automatically. The modal remains dismissible while a registration request is in progress; closing it leaves that connection attempt running and restores access to the home screen. Pending devices appear as connecting cards on the home screen. The home content is hidden from accessibility navigation while the modal is open.

Registered cards always provide an unregister entry through the card menu, including disconnected, failed, and connecting states. The action remains disabled while equipment changes or an uncertain/running machine operation prevents safe removal. Reconnection continues to hide stale readings and other controls.

All 32 screen tests passed, including modal discovery, category filtering, automatic success dismissal, close/stop-discovery behavior, and unregister visibility across connection states. Mobile TypeScript compilation also passed.


### Responsive connections and automatic discovery — 2026-11-13

A held scale-pairing test reproduced `categoryBusy` when issuing a command to the already ready machine. A screen test also reproduced a disabled close button during registration. The cause was application-level blocking: one global equipment-change lock prevented unrelated machine commands, and one screen-wide busy flag disabled controls and modal dismissal throughout connection setup.

Equipment-change locks are now scoped to machine or scale. The category being connected, replaced, or removed remains protected; commands, telemetry, and selection for an independent category can proceed. Manual pull checks acquire and release a category lock around each device rather than holding both categories across the full operation. Existing machine-operation safety restrictions remain in place. Native Android BLE operations already run on the dedicated BLE handler thread; no native UI-thread changes were required for this reproduced interaction failure.

The registration sheet starts discovery automatically when opened. It displays search progress without a search/stop button while searching. After discovery completes without matching candidates, it shows the search action for another attempt. Both native implementations already bound discovery to 15 seconds. Closing the sheet cancels discovery, including a search still waiting for permission, while a connection already initiated by the user continues. Closing or leaving the sheet does not replay device commands.

Regression tests hold a scale connection while the ready machine accepts a clock command, hold a machine connection while scale controls and scale selection remain available, verify modal dismissal and language selection during a pending connection, and cover automatic discovery and the empty-result retry action.

All 103 mobile tests passed across six suites after these changes. Mobile TypeScript compilation, ESLint, affected-file formatting, and `git diff --check` passed. The reproduced failures were application-level locks in the protocol-backed and screen tests; a physical-device native ANR was not reproduced or claimed as resolved.


### Card action menu and manual disconnect — 2026-11-13

Each card has one vertical-ellipsis button. Its anchored dropdown contains the available time-preset and machine-settings actions, disconnect when ready, and unregister in every connection state. Unavailable actions remain disabled, and tapping outside the dropdown or using Android back dismisses it. Menu selection dismisses the dropdown before performing the chosen action.

Disconnect keeps the saved registration and presets, closes the native link, clears transient readings and timers, and cancels reconnect work for that device. A session-local manual-disconnect marker excludes it from automatic disconnect-event retries and foreground/Bluetooth restoration. Explicit connect, registration, or pull-to-refresh can reconnect it and clears that marker. The marker is not persisted: the existing launch-time auto-connect behavior remains after a fresh app process starts. Machine-operation and same-category command/connection guards also protect manual disconnect.

The private intentional-close path unsubscribes and removes connection ownership before closing the driver, preventing close callbacks or late responses from scheduling recovery or repopulating cleared telemetry. Regressions verify registration retention, no control command on disconnect, no reopen after 20 seconds plus foreground restoration, explicit reconnect recovery, per-card action routing, hidden dropdown actions before opening, and unregister availability in disconnected states.

All 105 mobile tests passed across six suites for the card-menu/disconnect change. The manual-disconnect regression was also rerun after retaining the device's selected flag, so a later pull checks that device rather than falling back to an older saved peer. Mobile TypeScript compilation, ESLint, formatting, and diff checks passed.

### Identity-first connection display and cached values — 2026-11-13

HappyGo and Black Mirror initialization expose an optional `onIdentified` milestone after a verified device-info/model response (TES08 uses verified standard device information). BOOKOO and Felicita expose the same milestone after their protocol evidence: BOOKOO Ultra/Mini on the first valid measurement or Ultra firmware reply, and Felicita on the first valid measurement, with Felicita using the user-selected model profile because no model field exists. The app durably saves the verified registration and publishes `ready` at that milestone, before the remaining initial queries finish. These queries continue in driver order and update individual fields as responses arrive. An `initializing` flag prevents using stale cached settings for control commands while those reads finish. Other categories remain independent. A later initialization failure keeps the verified registration and changes the link to disconnected; unknown/mismatched models and failed registration persistence never publish ready.

Each saved record now contains a separate `lastKnown` display cache for temperatures, settings, battery/charge flags, machine status, units and device information. Reconnection restores those values for display until fresh replies replace them. The cache never restores weight, elapsed time, timer-running flags, connection state, or freshness timestamps. Scale weight, flow and elapsed time start at zero on every connection. A first connection without cached values uses unknown placeholders for machine temperature and battery, rather than inventing measurements.

Cache changes are coalesced over one second and flushed at initialization completion, link loss, intentional disconnect, and session disposal. High-rate scale weight/time samples do not enter the cache. Display-cache persistence is best effort; registration persistence remains required. Serialized cached settings restore their display structure without retaining protocol payload bytes.

Verification holds the first post-identity query for a machine and a scale, checks early ready plus cached values, releases it, and confirms fresh battery/settings replacements. The scale regression first receives nonzero weight/time, serializes and reloads its saved record, then confirms both fields start at zero. Additional regressions cover post-identity failure retaining registration, unknown models, failed persistence, cached displays with controls gated, and driver milestone ordering. HappyGo's 46 and Black Mirror's 43 driver tests passed. The mobile service suite (63 tests) and the remaining non-screen suites passed; the screen suite was rerun after updating its unknown-battery placeholder expectation.

### BOOKOO Themis Ultra registration — 2026-12-17

A reported connection issue showed the Add Scale sheet for `BOOKOO_SC_U 955927` remaining on "Checking model and settings…". `BookooDriver.initialize()` required an Ultra firmware response (`0x0C` to command `0x0A`) before identification. That query was documented only on 2026-12-08 for firmware release V3.0.4+ and is not answered by every scale, so registration could not complete when the reply was missing even while the normal `0x0B` measurement stream was available.

Both BOOKOO models now initialize from the first valid `0x0B` measurement frame, the same protocol evidence Mini already used. Ultra also sends a best-effort `0x0A` firmware probe: a valid `0x0C` reply populates firmware state and can satisfy evidence on firmware that supports it, while a missing reply or timeout is silent, non-fatal, and superseded immediately by a user command. Explicit `getFirmwareVersion()` keeps its protocol-confirmed, firmware-gated behavior. Driver tests (48) and the mobile equipment-session suite (107) pass; physical-device verification of the reported scale remains pending.
