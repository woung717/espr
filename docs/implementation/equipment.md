# Equipment management and controls

This is the current behavior reference for registration, saved equipment, manual controls, settings, and telemetry. The original delivery slices were T01–T05 and T07–T12 under [GitHub #1](https://github.com/woung717/espr/issues/1); these slice numbers are not issue numbers. T06 was removed from scope. Remaining product work is described in the [specification](../specs/mobile-app.md).

## Ownership and supported equipment

The app supports HappyGo PCM03, PCM03S, PCM03SPRO, PCM03SMAX and PCM03SMAXP, and Black Mirror OLD_DOUBLE/TES08, DOT/TES017, BASIC3/TES016 and ESPRO/TES015. One selected machine and one selected scale can connect independently; multiple registrations can be saved.

Manual command encoding, response parsing, model checks, and queues live in the driver packages. The Expo module owns OS BLE connections, pairing, and transport callbacks. Automatic extraction has a separate single computation owner in the shared Rust core; see [automatic extraction](automatic-extraction.md).

Registration, selection, presets, preferences, and a separate display cache are stored locally. A verified identity can publish ready before subsequent initialization queries finish; `initializing` keeps controls gated until fresh settings arrive. Unknown models and failed registration persistence never publish ready. Last-known machine settings and battery readings can populate the display cache; weight, elapsed time, running flags, connection state, and freshness timestamps are never restored from it.

Connection discovery, protocol evidence, retry budgets, per-device MTU, manual disconnect, and category-scoped locks are documented in [registration and connection](registration-auto-detection.md). Immediate operation encoding, confirmed start/stop, temperature normalization, and write pacing are documented in [machine operation and recovery](machine-operation-recovery.md). Those references also retain evidence needed for firmware research.

## Machine controls and settings

Manual modes are heated extraction, hot water, and extraction only. Transport completion or a command receipt alone does not confirm physical operation. A fresh running/completed report confirms start, and a standby/completed report confirms stop. An unconfirmed operation persists an equipment-change lock; restart or reconnection never replays a start, temperature write, or appointment. Reconnect the same machine and read its actual state to recover.

For machine states 1, 3, and 5, the corresponding action becomes Stop and the other operation actions are disabled. The preheat sheet includes an extraction switch that defaults to on and reloads the last choice stored with the device. Preheat temporarily applies the selected preheat temperature and a fixed extraction profile (pressure 8, pre-infusion time 0, pre-infusion wait 0, extraction time 200 in device units). With extraction on it runs heated extraction; with it off it runs the machine's heating-only (`hotWater` work mode) cycle. Once completion or manual stop is confirmed, it restores the exact previous Fahrenheit wire target and extraction settings. Restoration waits across a bounded reconnect/initialization window for an idle, ready machine and command availability, then makes at most three write attempts. While an uncertain or active operation state blocks restoration, it reads fresh status instead of leaving the lock waiting for an app restart; after a failed preheat start, the machine returns to idle and the previous settings are restored automatically so preheat can be started again without reconnecting. An uncertain start does not permit an unsafe immediate restoration.

Temperature and extraction bounds come from device responses. Celsius confirmation uses the original app's rounded display conversion; Fahrenheit confirmation requires an exact match. Pressure is presented as Low/Medium/High using the original range mapping, without inventing a physical unit. Pre-infusion time and wait time retain device units; the optional extraction setting advances by ten native units. The original appointment sound ordering is Ding dong, Di di, Bu gu, Bi bi.

Picker and slider edits automatically enqueue immutable settings snapshots in one FIFO queue. Each request waits for command/readback verification. Failure clears unsent requests without replaying the failed mutation; fresh edits can start a new queue. Intermediate readbacks do not overwrite newer edits. Closing a sheet retains scheduled writes, while unmounting its device controls cancels unsent work. Initial synchronization does not enqueue writes. The temperature picker centers only after viewport and padded content dimensions are known and does not write merely because it aligned.

Named presets store temperature and extraction settings on the phone; selecting one applies them through the same verified command path. Preset naming is an overlay in the existing settings sheet, not a second native modal. The underlying sheet is hidden from accessibility and dragging while naming. Handled keyboard taps reach Save on the first tap; successful saves close the name entry and errors preserve it. Automatic extraction only selects a preset into a temporary profile stored with the last-known values; when no profile exists, entering the setup screen captures the machine's current settings. It applies the stored profile when a shot starts and restores the previous target and extraction settings when the shot finishes or is stopped.

Appointments expose supported mode, time, silent/alarm behavior, four sounds, and enabled state. Saving synchronizes the local clock first and reads settings back. The reservation and immediate-operation mode encodings differ; see the operation reference.

## Scale readings and timers

Weight comes from the selected driver's normalized sensor. OLD_DOUBLE requires an explicit Total, Lower, or Upper choice; upper weight uses the driver's clamp. Its protocol has no timer report, so the display identifies its monotonic timer as App timer. Legacy tare/timer writes confirm transport completion only. A connection ending clears transient weight and the app timer.

The live weight reading shows a dotted underline and becomes tappable only while it is between 10 and 22 g. Tapping stores the displayed grams as the next automatic-extraction dose and shows a transient confirmation toast. Readings outside that range stay read-only. The dose is applied when the automatic extraction panel next opens.

Timer mode starts from a weight rise after zero. Manual start, pause, resume, and reset remain explicit actions. Tapping an active timer immediately shows zero and disables further timer actions while the existing stop-then-reset sequence finishes. Pending time notifications cannot overwrite this local feedback. A failed stop does not issue reset; a failure restores the latest reported timer and existing error feedback. Command ordering and driver pacing are unchanged.

## Battery reporting

HappyGo status retains its raw battery value. The percentage is clamped to 0–100, with an explicit full-charge flag taking precedence and yielding 100%. Charging and full charge remain distinct. The original PCM payload stores battery in `payload[1] & 0x7f`, charging in `payload[2] & 0x80`, and full charge in `payload[2] & 0x40`.

Black Mirror battery replies provide level and percentage separately. Numeric display uses the percentage, clamped to 0–100. Neither charging nor full charge is inferred from level. Card badges use ten-percent icon steps, preserve fill in charging icons, and expose accessible labels. Unknown values are not fabricated; disconnected cards hide stale battery badges.

Previously captured PCM03SMAXP payload `01 55 84 22 00 00` means 85%, charging, not full, 34°C, standby. DOT payload `02 47` means level 2 and 71%. These values came from fresh read-only queries, not proof that a charger had reached 100%. Original decoder references are HappyGo `PcmDevice._onGetDeviceState` at `0x866ca4`, and Black Mirror `BleService`, `ble/b.java`, and `views/DeviceStateView.java` in local analysis.

## Foreground telemetry and selective recovery

The active equipment screen starts a 10-second response/battery interval while any registered device is ready. It queries ready devices only and cancels the interval after the last ready connection ends. Machines use status, modern scales use battery, and TES08 uses device-information reads. Foreground resume also refreshes connected equipment. Polling never opens a disconnected device; the removed periodic reconnect watchdog and its retry-budget reset are not part of current behavior.

Successful reads record monotonic `batteryCheckedAtMs`; freshness is not persisted. Status and battery share a per-device background-read promise and do not set the user-facing `commandPending` flag. Duplicate reads share work. User commands reserve their slot, wait for an existing read, recheck connection ownership and any idle-machine requirement, then proceed. Background reads do not interrupt a command.

An unanswered periodic read closes only the captured connection, clears its telemetry/timer, and marks it disconnected. An uncertain machine operation keeps its recovery lock. A late failure cannot close a replacement connection. Disconnect events during an outstanding telemetry read do not schedule reconnect; cleanup cancels that device's queued retry. A healthy peer keeps polling. Other disconnect events retain bounded event-driven reconnection.

Pull-to-refresh checks the selected machine and then scale through their existing drivers. Healthy links and readings remain; only an unavailable or unresponsive device is reopened with a new connection token. Concurrent pulls share one attempt, and the spinner lasts through completion. User commands prevent an interfering manual check/rebuild. Reopening never replays control mutations. Its affected card retains identity but hides stale telemetry and controls until initialization supplies usable state.

The native adapter snapshot reports Bluetooth permission/power and scanning, not per-device GATT health. A cached ready label does not prove data exchange. A previously reported foreground failure was not reproduced in a short read-only trial; a screen-off trial stopped at the lock screen, and hot-refresh observations were excluded. The unresolved physical failure needs its own reproduction before a cause is attributed.

## Validation boundaries

Driver-backed session and screen tests cover identity/persistence gates, independent categories, settings bounds/readback, uncertainty recovery, presets, appointments, timer feedback, battery precedence, shared reads, polling failure isolation, and selective reconnection. These tests do not establish physical compatibility across all model/firmware/OS combinations or background execution guarantees. Use the commands in the [mobile README](../../apps/mobile/README.md) and record hardware verification separately.

The Gradle resolver compatibility patch remains maintained through `patch-package` and mobile postinstall. Generated Android/iOS projects, dependencies, and tool outputs are not implementation documentation. Historical per-change test counts and completed deployment receipts have been removed in favor of this behavior reference and the regression suites.
