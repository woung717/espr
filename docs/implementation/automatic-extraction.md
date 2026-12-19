# Automatic extraction and whole-shot adaptive prediction

Automatic extraction lives in a separate tab next to Equipment. The service owns the controller;
switching tabs does not interrupt a shot. Equipment and extraction UI code have separate folders.

## Execution ownership

Automatic control now follows native BLE receive → Rust protocol parsing/features/prediction →
Rust stop decision/framing → Kotlin/Swift write on the existing GATT connection. JS only starts or
cancels a session and renders snapshots. Ordinary registration, settings and manual commands still
use `apps/drivers/happygo-ble`, `apps/drivers/blackmirror-ble`, `apps/drivers/bookoo-ble`, and
`apps/drivers/felicita-ble`; Rust mirrors the critical protocol subset for all of them. Protocol
regressions cover framing, checksums, fragmented input, units, BOOKOO/Felicita frames, and legacy
sensors.

The native host captures connection tokens, reserves both links, timestamps notifications before
forwarding display events to JS, drives a 50 ms watchdog and sends stop actions before publishing
UI snapshots. Ordinary JS reads/writes/disconnects are rejected for reserved links. Machine commands
are spaced by 180 ms, scale commands by 100 ms; GATT completion and protocol receipt are both
required before advancing. A stop receipt missing after 180 ms is retried at most twice (three total
transmissions) because stop is idempotent; no other mutation is replayed. A retry is sent only after
the previous GATT write completes. Missing confirmation then triggers read-only status verification
and a bounded start-status loop tolerates delayed machine state updates.

Background entry requests a stop from the native lifecycle handler. The implementation is still
foreground first: there is no foreground service or iOS background execution guarantee, and force
termination can prevent stop delivery. A disconnected or suspended process never silently resumes
an unfinished shot. The prior design remains under ignored
`analysis/common/docs/PREDICTIVE_EXTRACTION_CONTROL_DESIGN.md`.

Build prerequisites, numerical-library choice and validation notes are in
[`apps/native/extraction-core/README.md`](../../apps/native/extraction-core/README.md).

## Reference trace and seed

Blackmirror record 284832 contains 353 samples at 100 ms spacing, ending at 35.3 s and 50.4 g.
At 16 s the yield is 45.4 g with approximately 3 g/s immediately before flow falls; about 5 g arrives
later. This supplies a provisional 1.6 s prior, not a verified stop label. No recorded stop timestamp
or uninterrupted three-second zero-flow interval exists in that trace. The trace remains a replay
fixture and is never automatically used as a successful training shot.

The saved Blackmirror export is also converted to the native history format in
`apps/mobile/assets/extraction/blackmirror-284832.json` and imported into the connected
Android app's private `extraction-rust-v1` directory under its SHA-256 shot-ID filename.
The stable ID is `imported-blackmirror-284832`; importing it again does not duplicate it.
The file preserves all 353 exported yield/flow pairs and their original timestamps.
Its duration is the actual final sample time (35.3 s); the source's 35 s duration field,
93 °C record temperature, original date string and Unix start time are preserved as metadata.
Dose, target, extraction mode and hardware identities are unknown, rather than inferred from
the final yield or today's connected devices. Nullable historical settings display as dashes.
There is no recorded control-flow estimate, prediction, verified stop or stop-time feature
vector; the display-only empty model metadata is never used to train. Native retraining
excludes this completed imported record. The history list/detail identify its source, show
its real curve and permit ordinary persistent deletion. No startup seeding restores it after
deletion, and importing does not replace any existing record or current model.

## Causal predictor and RLS

Control flow uses the existing weighted regression over up to 800 ms of accepted weight samples,
requiring four points over at least 300 ms. No additional filter was added. Reported scale flow is
stored separately and used for finalization when available.

Sustained outflow requires three increases of at least 0.05 g, at least 0.3 g net increase and at least
400 ms within a 3.5 s window. Gaps over 1.5 s, non-monotonic timestamps or decreases over 0.05 g
reset the detector. Outflow during pre-infusion is outflow; it does not imply a pump stage. Ambiguous
first-drop delay and total shot time are excluded from the predictor.

The schema-10 model has thirteen features, bounded to ±3 after normalization:

- Intercept; one-second mean canonical flow; mean flow since sustained outflow; outflow
  duration; current conditioned yield.
- Dose. Dose defaults to 18 g or the previous input; target defaults to twice the dose and remains
  editable. Bean/grind labels are not required: observed trajectories represent their effects
  without claiming that all hydraulic differences are identifiable.
- Pre-infusion time and wait from actual machine readbacks. A missing pre-infusion readback maps to
  zero; the enabled flag is not a separate coordinate because zero time already encodes disabled.
- Target temperature and pressure setting code. Pressure is a protocol setting code, not measured
  pressure in bar. Missing context maps to zero.
- Canonical-flow trend over at least one second, canonical-flow/mean ratio, and measured
  temperature.
- Temperature age, RTT, scale interval/jitter, receive age, availability flags and flow variation
  remain in the records and diagnostic snapshots but are not model inputs.

All scales share one canonical flow definition: the positive change of conditioned weight over one
second, `max(0, Wq(t) - Wq(t-1s)) / 1s`, on an integer 0.1 g/s grid. Conditioned weights use the
measured idle classifier and bounded adaptive conditioner described in
[extraction flow conditioning](extraction-flow-conditioning.md); raw weights and raw reported flow
remain in raw samples/packets, while `reportedFlow`, `controlFlow`, `reportedFlowMean` and legacy
decision fields stay available for diagnostics and old-history display fallback. Prediction is
`referenceWeight + clamp(coefficients · features, 0, 15 g)`.

The default initial schema-10 model is seeded from the neutral prior by replaying 33 eligible
archived DOT shots under the new canonical-flow features and 3-second zero-flow labels. Existing
records with less than 3 seconds of terminal zero-flow data were extended by simulating the
observed late-tail drip distribution (provenance hashes and simulation details are recorded in
`math.rs`, [ADR 0006](../adr/0006-three-second-settling-and-extended-seed.md), and the conditioning
design). Fresh installs, missing model keys, and malformed or
incompatible schema-6..9 stored models reset to this seed; compatible schema-10 catalogs remain
authoritative. ndarray performs the 13×13 regularized RLS update with observation-noise
regularization 0.1, forgetting factor 0.99 and innovation bounded to ±8 g. Starting
coefficients/covariance stay frozen for a shot; learning changes the next shot only.

Schema-6..9 records replay by projecting their frozen non-flow coordinates onto the thirteen
schema-10 coordinates and reconstructing canonical-flow features from stored accepted weight
samples at the decision time; stored labels and original record files are not rewritten. Stored
older models reset to the seeded schema-10 model instead of reinterpreting old coefficients on a
different feature set. Unknown or malformed schemas also reset. See
[ADR 0005](../adr/0005-unified-weight-conditioning-and-canonical-flow.md) and
[extraction flow conditioning](extraction-flow-conditioning.md). Earlier model comparisons are in
[extraction-model-evaluation.md](extraction-model-evaluation.md).

The predictor estimates all weight from the decision reference to the final stable yield. A separate
`flow * communicationLatency` correction would double count that increment and is not added.
Decision features, latency and machine context are frozen at stop, not reconstructed from later samples.

## Preparation, stop and learning

Preparation is now five machine status queries → five scale battery queries on query-capable
Black Mirror scales → per-device median RTT (third sorted value) → automatic tare → extraction
start. Each query needs both GATT completion and a valid matching response, with existing command
spacing. Missing/invalid responses or a write failure abort preparation without taring or starting
the machine. The UI has a separate measuring phase and a preflight-failure message. Preflight has a
separate 25-second bound and commands, including tare, retain two-second response timeouts.

The medians are fixed machine-status/scale-query features for that shot, not substituted start/stop
RTTs and not an extra `flow * RTT` correction. Start and stop RTTs are measured during their actual
operations. Neither JS command history nor previous native records seed any RTT. The five raw RTTs,
medians and statistic name are saved in `summary.preflightRtt`. OLD_DOUBLE, BOOKOO and Felicita have
no scale query protocol, so only the machine is probed; `scaleQuerySupported` is false, scale query
RTT stays unavailable, and tare is confirmed by GATT write completion plus a fresh weight within
±0.2 g. OLD_DOUBLE sends `[0]`, BOOKOO sends its XOR-framed `0x01` tare command, and Felicita sends
`0x54` (`T`).

The Rust control owner also decodes the scale notification streams directly for automatic
extraction. BOOKOO accepts 20-byte `0x03 0x0B` XOR-checked measurement frames and normalizes the
documented hundredths-of-a-gram payload; device-reported flow remains diagnostic only. Felicita
accepts 18-byte `0x01 0x02` frames with the same gram/ounce decoding, sign rules, and
battery-independent sample path as the TypeScript driver, with no device-reported flow. Both use
the same idle classifier, bounded weight conditioner and canonical flow as DOT; malformed frames
are ignored and stale streams still trigger the existing 1.5 s stop. Felicita Arc, Parallel, and
Incline share this path; the registered model remains the user-selected profile.

The service binds real connected identities/models/firmware, not caller-supplied model labels,
and accepts all app scale families: Black Mirror, BOOKOO Themis Ultra/Mini, and Felicita
Arc/Parallel/Incline. Both devices must be initialized, idle and available. Automatic tare must
receive its protocol receipt (or transport completion for OLD_DOUBLE, BOOKOO and Felicita), then a
fresh, finite, non-overloaded weight within ±0.2 g before
machine start. Only reports received after completion of the current tare command are accepted.
An out-of-range/invalid weight or five seconds without a fresh weight requests another tare,
without a zero-confirmation error. A fresh idle weight that reaches 1 g in magnitude or changes by
1 g from the previous idle sample before machine Start retries tare without a separate error,
sharing the bounded three-retry limit; if it persists after those retries, or Start was already
transmitted, the shot faults with the dedicated `initializationFailed` reason and does not send a
machine Start command still in preparation. Pre-tare frames still in flight after transport
completion use the same retry path, and an in-flight pre-start query remains owned until it
finishes before the retried tare is sent without enqueueing Start. Tare is limited to the initial
request plus three retries (four transmissions total); exceeding that limit faults with
`tareFailed` instead of retrying until the overall shot limit. Retries reset the
receipt/measurement state, preserve RTT results and retain at least 100 ms command spacing.
Queued/in-flight retries cannot be bypassed by cached zero reports or duplicated by additional
weight reports. Manual cancellation,
disconnect and the existing overall time limit still apply. Tare command rejection, write failure
or missing protocol receipt remain command failures, distinct from zero verification retries.

The automatic extraction header places a borderless overflow menu to the right of history.
Its only item is Load preset. Selecting a preset does not write the machine immediately; it
stores a temporary extraction profile on the saved machine record through the last-known
display cache, so the same temperature with its unit, pressure, pre-infusion times and
extraction time reappear after the app restarts. When no profile exists, entering the setup
screen captures the machine's current temperature, unit and work parameters as that profile
and stores it; starting extraction repeats that capture only as a fallback. Later starts reuse
the stored profile even if the machine's current settings changed in the meantime. The setup
screen separates the read-only machine-temperature and scale-weight card from the automatic
extraction settings. The settings list shows extraction temperature, pressure, extraction time,
pre-infusion time and wait time; tapping any value opens a draft editor laid out like the
machine extraction settings and scrolled to that value's control. Saving the draft stores the
profile only in the phone-side last-known display cache. The editor never writes work
parameters, temperature, unit or any other machine setting. The setup card no longer shows a profile name, bookmark, Change preset
action or temporary-profile caption; presets remain available from the overflow menu.
Outside the
development simulation path, every start backs up the current Fahrenheit wire target, display
unit and work parameters, validates the complete profile, applies it through the verified
readback path, and then starts the native session. Completion and manual stop restore the
backup with the same idle/command readiness rules and three-attempt bound used by preheat. A
nearly full-screen sheet opens when the shot starts and holds the whole extraction view:
phase, elapsed time, current yield, target yield, flow, target progress, the details, the
brewing curve and, on failure, the save action. Until extraction starts, the top metric row
shows the latest sampled machine temperature and the configured extraction temperature instead
of the zero yield/time/flow readings. Once extraction starts, yield/flow/time replace that
row and the live machine temperature received during extraction joins the same metric row
at the same text size. The completed/fault result does not show the recorded measured
temperature and instead shows the configured extraction temperature in that row. The sheet
cannot be dismissed while the shot is running; the stop action is the only way out. When the
shot completes the same sheet switches to the result and stays until Back to setup is pressed. The setup settings, dose and
target steppers, mode choice and start control stay disabled while a shot is active. The menu
still does not expose the full machine settings sheet.

Development builds (`__DEV__` or an application id ending in `_dev`) may run automatic
extraction without a connected machine or scale. The app header shows a `Dev` badge beside the
wordmark, and the setup screen no longer displays a development-mode caption. The setup screen
remains available and uses
93 °C, pressure 8, pre-infusion time 0, pre-infusion wait 0 and extraction time 200 when neither
a stored profile nor machine readback is available. This simulation path performs no BLE
writes and never starts or stops a machine; a connected machine only supplies last-known
context. It resamples up to twelve recent non-example, non-simulated records, trims any
idle lead-in before measurable outflow and any long settled plateau after the recorded
stop, applies one shot-level time warp with a low-frequency wobble, and replays the
resulting monotonic weight curve at an accelerated rate. Combined hot extraction first plays
a ten-second simulated heating phase: the reported machine temperature rises from the current
reading (or 25 °C below target when no reading exists) to the recipe target, and the live sheet
shows both temperatures. Brew-only simulation skips that phase. Every simulated shot then
starts with a two-second idle lead-in; the replayed pour eases in over roughly a second, so
the flow climbs from zero instead of jumping to its working rate. The simulated stop follows
the source curve's stop position with a small random offset. Reported and control flow
come from a moving average of that curve with a bounded per-sample slope, so the synthetic
signal does not jitter like noise.
The scale reading shows the simulated yield while the shot is on screen and no real scale
value is available. Completed and manual-stop records are written to the legacy MMKV
extraction store, appear in history, carry a `devSimulation` event, omit stop features and
remain ineligible for automatic learning or retraining.

Stop is latched once predicted final yield reaches target after measurable outflow, or measured
yield reaches target. The shot never restarts automatically. Dose is restricted to 1–40 g and target
to 1–200 g. Scale staleness over 1.5 s, invalid measurements, overload, cup movement, a five-minute
shot limit from the shot origin, connection loss or background entry requests a stop and excludes
learning. Post-stop observation is bounded to two minutes after the stop.

A target or manual stop whose machine state is not confirmed within eight seconds is recorded as
`completed` with `reason=stopUnconfirmed`, not as a fault. The eight-second latch is final: a later
state report is kept for diagnostics but cannot re-confirm the shot. The record continues until
the canonical flow is exactly zero and conditioned weight is stable within 0.05 g for 3 seconds,
then stores `finalGrams` at that point. Missing samples or missing canonical flow never count as
zero and do not advance settling. `stopWeightGrams`, `stopCanonicalFlow` and `stopElapsedMs` still
describe the stop decision. Non-target stop reasons keep their own fault reasons rather than
becoming `stopUnconfirmed`.

A machine that reports standby before the app's own stop is treated as the stop itself. The start
status confirmation arms the standby tracker immediately in both modes. During extraction, two
consecutive standby states (0/2/4/6) latch `reason=machineStopped` at that moment, freeze the stop
decision values and enter settling directly: no Stop command is transmitted because the pump is
already idle, and the state report itself sets `stopConfirmed`. The same zero-flow stabilization
rule then finishes the shot. During heated extraction, two consecutive standby states after the
confirmed running start fault immediately with `reason=machineStopped` and no extraction start
clock; this releases the session promptly so the temporary recipe settings are restored instead
of waiting for the five-minute shot limit. A single standby report is ignored, and a shot already
stopped by the app keeps its original reason. If the state report was wrong and the pump keeps
running, the existing post-stop bound still ends the record. `machineStopped` records are retained
in history but never train automatically; a dying-flow stop has a drip tail, not the residual-flow
tail the target-stop model learns.

The label is `finalStableWeight - weightAtStopDecision`. Learning requires target-driven stop,
stop verification, full stabilization, stop flow at least 0.3 g/s, nonnegative residual and absolute
target error at most 10 g. `stopUnconfirmed` records never train automatically. Normal completed
target shots train automatically and can be explicitly excluded or re-included for a later manual
rebuild. Any manually saved failure can be explicitly included in a later manual retraining
rebuild; it keeps its failure reason and `stopConfirmed` value, including `phase=fault` and
`reason=stopUnconfirmed`. Other manual, fault, background and interrupted shots and the display
example do not train automatically. A learned model is usable only after its record is atomically
persisted.

## Storage and UI

Native files live in the app-private `extraction-rust-v1` directory with SHA-256 shot-ID filenames.
They hold summary, accepted samples, raw native packets, receive/process timestamps, reported and
control flow, predictions, frozen decision features/model, machine observations, events and the next
learned model. Live snapshots remain in memory; an ordered I/O queue atomically writes only
retained completed records. Faulted/interrupted shots and extraction lasting under five seconds
are not archived or trained. App-data clearing/uninstalling removes saved records. The committed
model catalog takes precedence after history maintenance. Before a catalog exists,
the newest committed trained model for the same device/model/firmware/sensor/mode key seeds the next shot.

Existing MMKV `espr.extraction.*.v1` history remains readable and merges with native history by ID.
A compatible legacy model seeds the first native shot; later native learned models take precedence.
There is no automatic history eviction.

Dose/target share a row with a small colon. Tare runs automatically before each start. During and
after extraction, live/final yield, flow, prediction, graph, error and learning state remain visible.
On the result, extraction error, dose/target and the decision prediction share one compact summary
row, and the learning state appears as an icon beside the phase. Back to setup explicitly dismisses the result; switching tabs keeps it. The header list icon opens
history in a modal with drill-down detail. One synthetic example is display-only and never trained.

The automatic tab remains reachable while disconnected. Setup shows a connection placeholder
until both selected registered devices are ready and Bluetooth is powered on. An undiscarded
shot result and its graph remain visible so a failure can be inspected and saved offline. The connection button returns to Equipment. Draft inputs and shot state
are retained across this display transition; the history modal remains available offline.

The Blackmirror-style graph overlays blue (#60A5FA) yield and cyan (#22D3EE) flow on a dark
plot with left g/right g/s axes, mm:ss ticks, toggle pills and data dots. Touch or drag
inspection follows the touched horizontal position, interpolates both curves at that instant,
and marks every visible curve. A balloon anchored above the higher visible curve shows time,
yield and flow at the same interpolated instant; its border uses the fixed text color so it
does not change with the curve under inspection. Hidden curves are neither drawn nor marked.
Display downsampling never discards stored samples.

Fullscreen uses the available safe-area height in either orientation and has a close action;
its redundant expand/shrink icon is omitted. Expo configuration and Android/iPhone orientation
declarations permit landscape; iPad already permitted it. Orientation changes require an app
update, while chart rendering changes are served through Metro during development.

### Combined heated extraction and extraction clock

Heated automatic extraction uses the machine's combined command (`CMD 02 [01,01]`). It
never sends a heater-only start, an intermediate heater stop, or a second brew-on command.
The split-command approach was removed after the second work command appeared to be ignored
on the device. Both heating and extraction remain under combined work mode 1; manual/target
stops use `[01,00]` throughout.

Before dispatching that combined command, the session applies the recipe and reads fresh
machine status. If the measured temperature is above the recipe target, it polls status every
500 ms and waits until the reading is at or below the target (bounded to ten minutes), then
starts the heated shot. Brew-only mode skips this wait. The start action stays busy and a
non-dismissible cooling sheet shows the current and extraction temperatures while waiting.
Background entry, a changed link, a machine
operation or the time bound aborts the start and restores the temporary settings. This prevents
residual heat, for example after preheat, from making the machine begin extraction immediately.
A temporary automatic restore also survives a short disconnect or reconnect/initialization delay
(bounded to about a minute) without spending its three write attempts until the machine is ready
again.

After combined operation is confirmed, the app shows heating and polls status approximately
once per second when the queue is free. Fresh unsolicited status updates also count. The
first running status (state 1, no machine error) at or above the configured target Celsius
temperature schedules extraction start exactly 2000 ms after that observation. The native
watchdog or first scale report at/after that deadline latches `extractionStartedAtMs` to the
deadline and retains `timingSource: "temperatureTarget"`. Until then, the clock remains at zero
and the phase remains heating. The controller changes only its internal phase/clock; it sends
no extra work command. Later temperature reports cannot restart this delay.
This assumes temperature reaching target plus the two-second machine delay marks extraction
start, rather than claiming to observe pump activation. Repeated running states below target do not start the
clock; later temperature drops do not reset it. Cancellation or disconnection prevents late
status frames from starting the clock or advancing control.

Brew-only shots continue using the native transmission time of `[02,01]`, marked by
`timingSource: "brewCommand"`. Both modes keep the clock at zero until their respective
start observation, then persist `extractionDurationMs`. Live/history graphs shift points,
stop markers and inspection timestamps by that same origin. Post-stop drip observation
remains part of the displayed duration.

Raw `durationMs`, samples and events retain their session origin. Preparation/heating samples
remain in the record but are excluded from the prediction trajectory using a slice boundary
at the chosen start. The RLS feature schema/coefficients are unchanged; sustained-outflow
features remain distinct from the temperature-based clock assumption. Existing records with
no explicit start clock retain the previous display fallback (outflow origin for heated
records, original timeline for brew-only/imported records).

## Validation and limits

Rust regression tests cover fresh-zero verification, inclusive ±0.2 g bounds, out-of-range and
missing-report retries, three bounded tare retries, legacy tare completion, reply-before-write
completion, predictive stop and learning without JS, two bounded stop retries, a late receipt from a
retry, unconfirmed zero-flow completion without fault or learning, machine-standby stop latching in
both modes
without a new command, stale scale, write failure, stop latching, shutdown
of a completed result, fragmented/corrupt frames, unit/sensor conversion and TS numerical parity at 1e-10.
Service tests verify native delegation, suppression of JS commands and no fallback on an old binary.
The UI/service regression suites, formatter/lint checks, Android native/app builds for arm64-v8a/armeabi-v7a/x86_64, a packaged JNI call on the connected
Android device without actuating equipment, and Swift
Foundation/CoreBluetooth typechecking were run. A temporary Swift/Rust host test completed receive,
prediction, stop and atomic history/model persistence without a JS runtime, then was removed.

This does not establish real machine stopping accuracy or iOS application build success. Full Xcode
is unavailable in the current environment. Rebuild the native app before testing this migration;
Metro reload alone cannot supply the new native library and methods.

## Single computation owner after migration

The TypeScript automatic controller, residual prediction/learning functions, sustained-outflow
detector, model-default constructor/validator and unused command-timing collector have been removed.
Their regression behavior lives in Rust state-machine/math tests and the frozen migration fixture.
TS retains display types, the native UI adapter, device readback-to-context mapping, device/model
identity keys, and a legacy MMKV reader. The legacy reader only writes when marking an old interrupted
record; new records and learned models are native-owned. Synthetic display data has model metadata
only and cannot supply a trainable model.

## Record and model lifecycle

Android stores records under `Context.filesDir/extraction-rust-v1` (normally
`/data/user/0/com.espr.mobile/files/extraction-rust-v1`). iOS uses the application sandbox's
`Library/Application Support/extraction-rust-v1`. Each SHA-256 shot-ID filename contains JSON; data is
local, has no automatic eviction, and is removed with app data. Legacy MMKV history remains readable.

1. At start, the native I/O queue loads the authoritative catalog model, or before a catalog exists,
   the newest committed `trainedModel` matching the actual
   machine/scale IDs, models, firmware, selected legacy sensor and extraction mode. A legacy compatible
   model may seed the first native shot. Otherwise Rust uses its default initial model seeded from
   the release learned catalog. Dose, target, temperature and pressure are features, not separate
   model partitions.
2. The model is frozen for the shot. Fresh preflight median RTTs are measured before tare/start;
   historical RTT values are not loaded. Each accepted scale notification computes flow, whole-shot
   features and predicted residual once sustained outflow is established. Estimated final yield is
   current yield plus the bounded residual prediction. Reaching predicted target or measured target
   latches stop and freezes the training features at that decision.
3. The native host keeps live curves, raw packets/timestamps, features and events in memory,
   then atomically saves only qualifying completed records. UI history merges retained native files
   and legacy MMKV by shot ID; the synthetic example is never persisted or trained.
4. After verified stop and 3 seconds of exact zero canonical flow with stable conditioned weight,
   eligible target-driven shots perform one RLS update. The label is final stable yield minus decision-time yield. Manual,
   faulted, interrupted or example shots do not train by default. A saved failure can be explicitly
   included in later rebuilding as described below. Other eligibility bounds remain documented above.
5. `summary.model` records the model that made this shot's predictions; the same atomic JSON record's
   `trainedModel` stores the next model. Calculation occurs before persistence, but only a successfully
   committed model is available for the next shot. Save failures exclude learning; no coefficients
   change during a running shot. History curves are not automatically replayed/retrained on every start.

## Measured prediction cost on Android

On 2026-11-14, the current Rust release functions were measured on the connected SM-S911N running
Android 14, arm64. This was a standalone native computation measurement, not end-to-end instrumentation
of the app. It excludes BLE waiting/parsing, JNI/JSON serialization, watchdog scheduling, storage and UI.
The measured work was the actual `flow` → `features` → `Model::predict` implementation, using a learned
32-feature model and synthetic 100 ms sample histories. No production algorithm changed for the test.

Each case used 1,000 warm-up calls, then seven equal rounds. Dot-product-only rounds used 2,000,000
calls; combined-calculation rounds used 10,000 calls. Inputs and outputs passed through `black_box`.
The table reports arithmetic means across rounds, without subtracting loop overhead. Two traces
used either immediate sustained outflow or a 20-second zero-weight wait before outflow.

| Computation | Samples | Immediate outflow mean | 20 s initial wait mean |
| --- | ---: | ---: | ---: |
| Prediction dot product + clamp only | 32 features | 13.27 ns | Same standalone case |
| Flow + 32 features + prediction | 300 | 1.918 μs | 8.524 μs |
| Flow + 32 features + prediction | 600 | 3.397 μs | 9.855 μs |
| Flow + 32 features + prediction, stress history | 2400 | 29.434 μs | 36.074 μs |

The mathematical cost depends on history length and trajectory; these means are not runtime upper
bounds or measured BLE-to-stop latencies. The earlier 1,540 ns result was RLS learning on the Mac,
not this Android prediction calculation. Temporary measurement source, binaries and device files
were removed after recording these results.

## History deletion and explicit model rebuilding

The history detail header has a Delete record action with confirmation. Successful deletion removes
native JSON and any legacy MMKV index/summary/record entries, clears matching native/UI result caches,
and returns to the refreshed list. The synthetic example can also be deleted: a persistent MMKV flag
hides it without creating or deleting a real extraction file.

The history list header places Retrain model immediately left of Close. It builds fresh models from
the currently retained native and legacy records. Rust deduplicates by shot ID (native records take
precedence), sorts by start time and ID, separates the existing model keys, starts each group from
the Rust default prior, and applies each eligible decision snapshot exactly once. Recorded stop-time
features and the observed residual label are reused; later curve points are never substituted into
training features. Repeating a rebuild does not accumulate the same labels on already-trained models.
Examples, manual/faulted/unverified shots, incompatible feature schemas and invalid labels are excluded.
The completion message reports eligible records and model groups; zero eligible records resets to
initial priors instead of resurrecting an older model.

The authoritative models are stored in `extraction-rust-v1/models/state.json`, separately from history
records. The directory is app-private and survives process termination/relaunch. Before the first
record deletion, existing native models and legacy model seeds are snapshotted into this catalog, so
removing a history file alone never silently rolls back the active model. Explicit rebuilding replaces
the catalog using only the remaining records. Once a catalog exists, missing keys resolve to Rust's
initial prior rather than falling back to deleted history or old MMKV models.

Catalog writes use a temporary file, file sync and atomic rename. A failed rebuild retains the
previous catalog. Subsequent verified shots persist their record and update the catalog on the same
ordered native I/O queue. Seen shot IDs prevent stale historical checkpoints from overwriting rebuilt
models. Neither catalog loading nor rebuilding requires BLE connections, and no history action sends
machine commands. Automatic extraction and history mutations reserve the native host mutually:
start/delete/rebuild cannot race. History Rust operations run outside the live-controller registry
lock on the host I/O queue, and no prediction or learning implementation is added back to TS.

Validation: 142 mobile tests and 33 Rust tests passed, including deletion of legacy/native copies,
UI confirmation and errors, rebuilding/deduplication/order/grouping, repeated rebuild stability,
atomic-write failure, empty reset, stale model commits and subsequent incremental learning. Lint,
typechecking, Swift Foundation/CoreBluetooth typechecking and Android builds for all three default
ABIs passed. A temporary Swift/Rust native-host smoke test exercised rebuild, delete, reset and
mutual exclusion without JS or BLE writes; its source/binary were removed afterward. Full iOS app
compilation still requires Xcode.

## Short-interval scale update interruption

A captured DOT extraction stopped at 6.5 g against a 38 g target with `invalidSample`.
The next notification increased weight to 7.5 g after 60.47 ms, so the adjacent-sample
guard inferred 16.54 g/s and requested a stop. The scale reported 4.6 g/s, the existing
windowed flow estimate remained within bounds, and all machine status error codes were zero.
The stop was confirmed; this faulted record was excluded from learning.

The single-step check uses a minimum 300 ms span, matching the existing flow estimator's
minimum observation span. Large positive jumps and windowed flow above 15 g/s now only
latch `learningExclusionReason` (`weightJump` or `excessFlow`) and record an event.
Neither condition requests a stop or discards the sample. Target-based prediction and
stopping continue normally. The exclusion persists for the entire shot, including
anomalies detected during settling, and both live learning and explicit history rebuilds
reject marked records. No prediction features or additional filters were introduced.
The fault heading is neutral; the existing reason text identifies the interruption.

Validation: the anonymized 13-notification regression failed at exactly 7.5 g before
the fix and passed afterward. A temporary replay of all 83 pre-stop measurements also
passed and was removed. Permanent tests verify that large jumps and sustained excess
flow continue extraction, preserve the exclusion after flow normalizes and complete
without learning. History rebuild tests exclude otherwise eligible records with either
marker, alongside existing cup-removal, stale-scale and native stop/learning tests.

A follow-up device trace stopped on 3.3 → 5.3 g over 120.09 ms (16.65 g/s by the old
adjacent-sample rule). The installed package timestamp preceded the native fixes; rebuilding
alone had left the old Rust shared library on the phone. The anonymized notification sequence
now has a regression test and continues with the current controller. Native changes require
an APK update; Metro refreshes only replace JS and cannot deploy Rust/Kotlin changes.

## Starting while telemetry is in flight

Background battery/status queries intentionally leave controls enabled. The automatic-start
precheck previously rejected any nonempty `backgroundReads` map with `deviceUnavailable`,
so tapping during a normal query failed even when both cards showed connected. A deterministic
test holding a machine telemetry query reproduced that first-attempt rejection.

Starting now reserves automatic control synchronously, drains existing background queries,
and then revalidates foreground state, selected devices, connection identities, initialization,
pending commands and machine operation state before dispatching exactly one native start.
New telemetry reads and conflicting controls are blocked by that reservation. Device metadata
and machine context are captured after draining so the start uses the refreshed state.
A failed preparation releases the reservation without calling native start. Tests cover normal
draining, duplicate-start rejection, suppressed new polling, a running-machine response,
background entry while waiting and preparation failure. No BLE mutation is retried automatically.


## Offline estimated motion correction

A history record can carry `correction` metadata identifying its original shot, method,
raw-session interval and number of corrected samples. Such records are separate copies,
labeled Estimated correction, and use `learningExclusionReason: "estimatedCorrection"`.
Both live training eligibility and explicit rebuilding exclude that marker; a correction
never imports a `trainedModel` checkpoint or trains the same physical shot twice.

For the observed motion transient at displayed 33.75 s, four interior samples between
33.631 and 34.170 s were reconstructed with a local monotone cubic Hermite curve anchored
at 42.2 and 42.4 g, with the measured boundary flows as slopes. Reported flow in that interval
uses the derivative of that estimated curve, and affected 800 ms control-flow windows were
recomputed. These are estimates, not recovered measurements. The stable final yield (43.8 g),
original raw packets, original record and pre-transient stop decision/features were preserved.
The event occurred after the stop decision and does not change the existing learned label.
Original/corrected research inputs remain in ignored local analysis exports; no private device
trace is bundled into the repository for this correction.


## History retention policy

Rust `retain_history` is the authoritative history-retention policy. Automatic persistence accepts
only completed, stop-confirmed target/user-stop shots with at least 5000 ms of extraction.
Explicitly saved failures are a separate retention exception and are excluded from automatic
learning. Normal completed target shots can be explicitly excluded or re-included for a manual
rebuild, and any saved failure may be explicitly opted into a later manual rebuild.
When start/stop timestamps are available, the duration is `stopElapsedMs - extractionStartedAtMs`;
heating, preflight, tare and the post-stop stabilization tail cannot make a short shot eligible.
Exactly five seconds is accepted. Old records fall back to their existing extraction timeline.
Imported external recordings with unknown stop metadata remain readable when their recorded
duration is at least five seconds. Estimated corrections may remain visible but never train.

Rust batches include `retainHistory`; Android and iOS keep live/fault/short snapshots in memory
for the current result card, and write history files only when that flag is true. A later storage
fault removes the same record's file. No new unfinished checkpoint is left behind after process
termination. Both native history readers call Rust `historyList`, and the legacy JS merge uses
an equivalent display guard. Existing rejected files are excluded from history without silently
resetting an already committed model. Explicit model rebuilding also rejects these records.


## Manual retention of failed extractions

Faulted shots remain in memory and are not saved automatically. When a failed shot has samples,
the live result shows Save extraction immediately above the graph, including after a device
disconnects. The button saves the current native record atomically with `manuallySaved: true`,
preserving its fault reason, raw packets and samples. It then shows Saved; a write failure keeps
retry available. Saving is rejected while automatic control or another history mutation is active.
Manually saved failures remain visible after restart regardless of shot duration. They never train
automatically or commit a live model. Any saved failure that is explicitly opted in can be used by a
later manual rebuild; without the toggle it remains excluded. Starting another shot replaces the
in-memory result, so manual saving is available before leaving that result.

Negative calculated flow no longer requests `invalidSample`: a small downward weight transient
can continue through the existing estimator. The separate cup-removal, stale-scale, overload,
protocol and machine-error guards remain. Regression tests replay 0.2 g steps downward, verify
manual failure persistence/rebuild exclusion, and cover the heated two-second boundary and
cancellation during that delay.


## 3-second settling update (2026-12-19)

The stable-zero-flow completion window is 3000 ms, updated from the previous 2500 ms window after
shots could still be finalized while intermittent drips continued. Completion requires an accepted
measurement at or beyond the threshold; missing measurements never advance settling. Nonzero
canonical flow or a weight change of at least 0.05 g resets the window. A boundary regression
verifies that 2900 ms remains settling and 3000 ms completes with the current final weight and
target error. Existing target records ended at the old 2.5-second window; records with less than
3 seconds of terminal zero-flow data were extended for seed retraining using the observed
late-tail drip distribution, as recorded in
[ADR 0006](../adr/0006-three-second-settling-and-extended-seed.md). Live records written after
this change carry the `zeroFlowHeld3000ms` event.

## Per-record retraining preference (2026-11-16, updated 2026-11-17)

Normal completed target shots and saved failures expose an **Include in retraining**
switch in history detail. The per-record `includeInRetraining` preference is
persisted atomically by the native history service. Normal completed target shots
default to included; saved failures default to excluded. A toast confirms that the
preference applies on the next explicit model rebuild; switching alone does not
modify the current model. Preference changes are blocked while extraction or another
history operation is active.

A completed target shot toggled off is excluded from the next manual rebuild and
can be toggled back on. An opted-in manually saved failure can supply its final
recorded weight (or its last accepted weight when no completed final weight exists)
as the residual label. It must still have at least five seconds of actual extraction,
valid frozen decision features and model schema, sufficient stop flow, a valid
target/residual, and no sensor-based learning exclusion. The manual preference
bypasses the verified-stop and stop-reason requirements, so any saved failure with
usable measurements can be used; automatic learning still requires a completed,
verified target stop. Failure status, reason, `stopConfirmed`, and manual-save
provenance are preserved. Opting out excludes it on the next rebuild. The preference
governs manual rebuilds only; it does not rewrite the live `learningApplied` badge
or trigger automatic retraining.
Correction metadata is retained for auditing; history titles no longer append
“Estimated correction” or its Korean equivalent.

Storage transfer and offline maintenance procedures are documented in
[local data and maintenance](local-data.md).
