# PCM operation mode and state confirmation

## Reported symptoms

Machine start buttons displayed an error despite physical operation. Heating/extraction started heating without the intended extraction behavior.

## Original HappyGo evidence

The locally analyzed APK provides two distinct enums. `WorkMode` uses hot water 0 (`Obj!WorkMode@955b31`), heating/extraction 1 (`@955b71`), and extraction 2 (`@955b51`). `PcmMode`, used by appointments, instead uses hot extraction 0, hot water 1, and extraction only 2. The immediate work encoder incorrectly reused the appointment indices.

`_PcmMainScreenState._setWorkState` at `0x6715d0` passes the selected `WorkMode.index` to `PcmDevice.setWorkState` at `0x67176c`. The latter maps index 1 to `hotExtractioning`, 2 to `coldExtractioning`, and 0 to `hotWatering`. `PcmBlePack.setWorkState` at `0x671818` emits `[mode, enabled ? 1 : 0]` for command `0x02`. Its acknowledgment handler at `0x864bf8` publishes the requested state and completes the command; later device status updates report actual state. There is no app-side second extraction command after heating in this start path.

These addresses refer to ignored local analysis under `analysis/happygo/compact/flutter_coffeecup/` and `analysis/happygo/blutter/objs.txt`. No analysis binaries or generated dumps are added by this fix.

## Correction

Immediate work has its own mode mapping; appointment encoding is unchanged. Start sends one command. Stop is idempotent and waits 180 ms for its protocol receipt, retrying at most twice (three total sends) with the same 180 ms command spacing. After the start/stop attempt, the app polls status at 300 ms intervals for up to a 3 s confirmation window. The existing driver query timeout still bounds each read separately. A running or completed state for the requested mode confirms a start; standby/completion confirms a stop. A reported device error aborts confirmation. A missing stop receipt is not final: the 3 s read-only state check still runs and can confirm the stop. Missing confirmation retains the uncertain-operation safety lock. Other mutating commands are never resent.

## Regression verification

Public-session regressions use the real driver over a native peer with the original work indices and a stale first status read. They cover all three starts and same-mode stops. Another regression verifies that an acknowledgment without a state change still fails, retains the safety lock, and sends the start only once. Protocol vectors cover immediate start/stop values separately from appointment encoding.

Physical heating/extraction validation remains pending; automated tests do not actuate equipment.

Final automated checks: 142 tests passed (HappyGo 40, Black Mirror 42, mobile 60); all workspace TypeScript checks, mobile ESLint, driver Biome checks, and `git diff --check` passed. Mobile Jest used `--no-watchman` to avoid the previously recorded environment socket-path limit. The initial three public-session regressions failed with `operationUnconfirmed` before the correction.

## Temperature readback normalization

A physical PCM03SMAXP reproduced `invalidData` for 96, 92, and 91°C. Requests encoded 205, 198, and 196°F; readback reported 204, 197, and 195°F. All three responses round back to the requested whole Celsius value. The original HappyGo slider displays rounded Celsius converted from the device's Fahrenheit value (`pcm_circular_slider.dart`, `0x607f58` onward), and its temperature acknowledgment adopts the returned byte (`pcm_device.dart`, `0x864b0c`).

Temperature confirmation now compares Celsius requests using that display rounding, while Fahrenheit requests retain exact matching. The app retains the actual reported byte. Public-session regressions cover all three captured pairs and reject a genuinely different Celsius target and an inexact Fahrenheit response. These tests first reproduced three `invalidData` failures before the fix.

Current settings, preset entry, and automatic-save behavior are described in [equipment management and controls](equipment.md#machine-controls-and-settings). The earlier separate Set temperature action and header-folder layout have been superseded.

After the temperature and preset UI changes, all 148 automated tests passed (HappyGo 40, Black Mirror 42, mobile 66), along with workspace typechecks, mobile ESLint and driver Biome checks. The screen regression covers icon-triggered loading, deferred name entry, successful save and cancellation.

Post-change physical verification was interrupted by `deviceUnavailable` after development reload and does not count as a successful hardware validation. The pre-fix captured temperature pairs and automated regression results are recorded above.

## Automatic settings and preset dialog

Temperature picker edits, preset loading, and extraction slider edits now schedule automatic writes, without separate temperature or extraction Save buttons. A shared FIFO queue captures every edit as an immutable request snapshot. It waits for each session command (including response and readback verification) before sending the next request. Any failed request discards all unsent requests; no failed write is automatically retried. Settings remain editable while the queue drains, and intermediate readbacks cannot overwrite newer local edits. Initial reads and UI synchronization do not schedule writes. Closing the settings sheet retains already scheduled changes; unmounting the device controls cancels unsent changes. Operation locks also disable the temperature picker.

Save preset is the final settings-sheet action. Naming is a centered overlay within the same native sheet window, with focused name entry, Save and Cancel. Successful saves close only the name entry; failures preserve it and its error. The equipment ScrollView preserves handled keyboard taps so Save receives the first tap. The underlying sheet is hidden from accessibility and dragging while naming. Regression coverage includes FIFO ordering, cross-group serialization, failure-driven queue clearing, fresh edits after failure, automatic preset application, and same-window naming.

## Device battery badges

Machine and scale cards display reported battery percentages beside connection status, with battery fill in ten-percent steps, charging variants that retain the level fill, and an accessible label. Old standalone battery/charging text rows are removed. Disconnected cards hide stale battery values. Missing percentages are not fabricated. Charging/full indicators use explicit device state flags; the current Black Mirror response exposes level and percent only, so its charging state remains unknown rather than being inferred from battery level.

Final UI/queue validation: all 69 mobile tests passed, with TypeScript compilation, ESLint, formatting and diff checks passing. Together with the unchanged driver suites (40 HappyGo and 42 Black Mirror), the current regression set contains 151 passing tests.

## Picker opening alignment

The picker now measures the ScrollView viewport rather than its bordered parent and waits for padded native content dimensions before centering the configured value. Its layout effect realigns after content-size, viewport or selection changes, avoiding the initial scroll being clamped to stale native content bounds. A regression simulates content layout arriving after viewport layout: it failed before this correction and now verifies that 92°C is centered without emitting a temperature change. Picker and device-screen tests (15), TypeScript compilation and formatting checks passed.

## Rapid settings and command pacing

A physical SM-S911N / PCM03SMAXP session reproduced a lost `0x16` response on the fourth setting in a rapid burst. After 5 s, the driver deliberately invalidated the session on command timeout; the native link was not the first failure. A preceding 12-change trial remained connected but needed a read-query resend. A controlled change of only the minimum write interval from 20 ms to 180 ms completed 60 consecutive settings with verified readbacks and no disconnection. This supports the command-throughput hypothesis, but does not establish that all possible notification failures are eliminated.

The HappyGo driver's default interval is now 180 ms for all commands, as requested. Existing serialization, timeout handling, query retries, mutation no-replay policy and UI failure queue clearing are retained. A driver regression reproduces fast-command response loss and previously failed with `setTemperature` timeout; it passes with the paced default. Protocol intervals intentionally make multi-device integration scenarios longer, so their Jest timeout is 15 s.

The machine card no longer has a separate Stop button. For machine state 1, 3 or 5, the corresponding function becomes an accessible Stop action and displays the stop icon; the other two functions are disabled. Standby/completion restores the three normal function buttons. Screen regressions cover all three running modes and stop routing without issuing physical operation commands.

### Missing temperature receipt recovery

A subsequent final-code trial at 180 ms still lost a setter receipt on its fifth change. Pacing therefore reduces traffic pressure but does not eliminate notification loss. The original readback-based regression was expanded before the fix: a dropped receipt disconnected the driver, and a stale receipt incorrectly confirmed a different requested value.

After a completed native temperature write, a receipt timeout now keeps the link open long enough to issue a distinct `0x15` settings read. A matching value confirms the operation without another mutation. A mismatching value fails the save and clears the UI queue while keeping the responsive GATT link. If native write completion or readback also fails, normal invalidation/reconnect remains in force. Temperature replies are matched against the requested value to reject stale receipts. The mobile app avoids a duplicate read when driver recovery already returned verified settings. Other mutating commands retain their conservative timeout behavior.

The interval is measured from the later of the last native write and the last matching full response, including query resends. Unrelated notifications cannot postpone commands indefinitely. A regression models firmware that needs a cooldown after its response and fails with send-only spacing.

The final physical recovery trials distinguished save rejection from disconnection: one ignored write was reported as a failed save with the link still ready and the original 163°F setting restored. With additional post-response spacing, 24 consecutive changes succeeded before another ignored write; verification again rejected that change without disconnecting, and restored 163°F. The device can still ignore individual writes; the fix must not claim that all writes always succeed. Such failures now clear the unsent UI queue rather than needlessly closing an otherwise responsive link. No machine start, heating or extraction commands were issued during these hardware trials.

Final checks after recovery and response-based cooldown: HappyGo 45 tests and mobile 73 tests passed; all workspace TypeScript checks, mobile ESLint, driver Biome and diff checks passed. The final read-only physical check showed PCM03SMAXP ready and idle at its restored 163°F target. DOT was unavailable during final verification. Temporary tracing listeners and pacing probes were removed by cleanup/development reload; no physical start/stop command was used to validate the icon routing.
