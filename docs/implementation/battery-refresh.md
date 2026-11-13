# Battery reporting and refresh

## Investigation

The reported symptoms were a machine remaining at 85% and a scale in the seventies after charging. Two public-session regressions reproduced separate app defects before the correction: a raw 85% value overrode an explicit machine full-charge flag, and foreground resume did not refresh already connected equipment.

The original HappyGo PCM decoder reads `payload[1] & 0x7f`, charging from `payload[2] & 0x80`, and full charge from `payload[2] & 0x40`. A full-charge flag sets its battery-level display to the highest level. Original Black Mirror battery responses contain separate level and percentage bytes; its numeric display uses the percentage byte, clamped to 0–100. Battery level alone does not establish charging or full charge.

Local source references are the ignored HappyGo `PcmDevice._onGetDeviceState` at `0x866ca4`, and Black Mirror `BleService`, `ble/b.java`, and `views/DeviceStateView.java`.

## Changes

- HappyGo status retains the original `batteryValue` and exposes `batteryPercent`: an explicit full-charge flag gives 100%; other values are bounded to 0–100. Charging and full-charge flags remain distinct.
- A foreground-only battery refresh queries already connected machines and modern scales every 10 seconds and refreshes connected equipment on foreground resume. TES08 has no supported battery query, so its periodic health check reads device information instead. Disconnected devices are never opened by the periodic refresh.
- Periodic battery checks are independent of the machine's more frequent stale-status checks. Successful queries record a monotonic `batteryCheckedAtMs` without persisting transient battery state.
- Status/battery reads share a per-device background-read promise. They do not set the user-facing `commandPending` flag, so polling does not disable controls. Duplicate reads share the existing request.
- A user machine command reserves its command slot, waits for an existing read, verifies that it still owns the same connection, and then proceeds. Settings that require an idle machine recheck operating state after the wait. Background reads do not interrupt commands already in progress.

## Physical observation — 2026-11-13

Fresh reads while both physical devices were connected returned:

| Device | Payload | Interpretation |
| --- | --- | --- |
| PCM03SMAXP | `01 55 84 22 00 00` | Raw battery 85%, charging set, full-charge flag absent, 34°C, standby |
| DOT | `02 47` | Battery level 2, percentage 71% |

The displayed 85% and 71% matched fresh device responses rather than only cached screen values. These packets do not establish that either device is reporting 100%, regardless of its physical charging indicator. No charging/full signal is invented for DOT.

Only read commands were used for physical inspection; no heating, extraction, tare or settings commands were issued.

## Verification

Regression coverage includes full-flag precedence, unchanged non-full estimates, foreground battery refresh, 10-second polling for both categories, updated percentage rendering, disconnect/busy polling guards, and a held background read followed by a queued user setting. The background-read regression failed before the correction because polling set `commandPending`. It also checks that a newly discovered running state rejects an unsafe queued setting.

Final checks: 83 mobile tests and 45 HappyGo tests passed; workspace typechecks, mobile ESLint, driver Biome, formatting and diff checks passed. A second physical read returned machine 85% (charging, not full) and DOT 70%, demonstrating that the scale percentage had updated. Both device reads were observed with the background-read flag active and `commandPending: false`; both links remained ready.

## Manual reconnection and foreground investigation

The periodic connection watchdog and its 30-second retry-budget reset have been removed. Existing bounded retries triggered by a disconnect event and restoration on launch, foreground return, or Bluetooth activation remain. The battery timer runs only while the app is active and does not open disconnected equipment.

Pulling down and releasing the home equipment list checks the selected machine and scale, in that order. It queries machine status, modern-scale battery, or TES08 device information through the existing driver. An already pending telemetry read is shared. A device that answers keeps its connection and visible readings. Only an unavailable or unresponsive device has its reconnect timer cleared and its driver/native GATT link rebuilt. Concurrent pulls share one check/reconnect promise. The refresh indicator remains visible until the attempt completes. Commands already initiated by the user prevent a manual check/rebuild; reconnection never replays heating, extraction, or setting mutations. During reopening, the affected card retains its identity and shows only the connecting status: readings, battery, settings, registration actions, and equipment controls are hidden until initialization completes.

Before this change, `selectDevice` did nothing when a record was already `ready`. The public native adapter snapshot contains Bluetooth power/permission and scan state, not per-device GATT health. Consequently, the cached ready label or an adapter state of powered-on alone cannot establish that a device is still exchanging data. This is a verified limitation of the recovery path, not a confirmed explanation for every foreground failure.

Read-only physical inspection on 2026-11-13 found both PCM03SMAXP and DOT ready, driver-connected, with no pending command or background read. Battery queries responded in about 1.1 seconds and 0.2 seconds respectively. After a short home-screen/background transition, both devices again answered fresh queries. The reported foreground communication failure was not reproduced in that cycle. A longer screen-off check reached the phone lock screen and could not establish behavior after unlocking. Hot refresh while editing also replaced sessions, so those observations are excluded from the background-failure conclusion.

Regression coverage verifies retaining healthy links, rebuilding only an unresponsive link while retaining its healthy peer, unique replacement connection tokens, no replayed control commands, sharing concurrent requests, spinner completion, hiding stale readings and actions throughout connection initialization, foreground lifecycle handling, and no opens from periodic refresh of disconnected devices. The manual-reconnect test failed first because no such recovery API existed, then passed after implementation. Physical-device testing of the user's failing foreground state remains necessary before attributing a root cause.

All 91 mobile tests passed across six suites after the selective-reconnection and card-display changes. Mobile TypeScript compilation, ESLint, formatting for the affected TypeScript files, and `git diff --check` also passed. Temporary read-only debugger probes were removed; no diagnostic hooks were added to application code.


## Periodic response failure

The existing foreground 10-second refresh also checks whether each connected device responds. Machine status and modern-scale battery queries use the driver timeout/retry policy; TES08 uses standard device-information reads. A telemetry-read failure closes only the captured connection, clears its displayed telemetry and app timer, and sets its card to disconnected. An uncertain machine operation retains its check-device safety state. A late failure from an older connection cannot tear down a replacement connection.

The screen creates the 10-second interval only while at least one registered device is ready. Each tick queries only ready devices, so a failed device is excluded immediately while a healthy peer continues to be checked. Losing the final ready device cancels the interval; a later successful connection starts a new interval. Telemetry updates do not reset the interval. A screen regression covers the disconnected, connected, failed, and reconnected lifecycle.

Disconnect events raised while a shared telemetry read is pending do not schedule automatic reconnects. Failure cleanup also cancels any queued reconnect for that device. Other disconnect events retain the existing bounded event-driven retry behavior. Pull-to-refresh and foreground restoration remain explicit recovery paths. Polling does not lock the controls or open disconnected equipment, and a healthy peer continues to be queried even when the other device fails.

Protocol-backed tests independently drop all machine or scale replies, verify cleared disconnected telemetry and a healthy peer, advance 20 seconds, and confirm that polling has not reopened the failed device. The selective pull-reconnect regressions also continue to pass.

After this change, all 93 mobile tests passed across six suites; mobile TypeScript compilation, ESLint, affected-file formatting, and diff checks passed.
