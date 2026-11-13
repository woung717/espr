# Automatic extraction and whole-shot adaptive prediction

Automatic extraction lives in a separate tab next to Equipment. The service owns the controller;
switching tabs does not interrupt a shot. Equipment and extraction UI code have separate folders.

## Execution ownership

Automatic control now follows native BLE receive → Rust protocol parsing/features/prediction →
Rust stop decision/framing → Kotlin/Swift write on the existing GATT connection. JS only starts or
cancels a session and renders snapshots. Ordinary registration, settings and manual commands still
use `drivers/happygo-ble` and `drivers/blackmirror-ble`; Rust mirrors the critical protocol subset.
Protocol regressions cover framing, checksums, fragmented input, units and legacy sensors.

The native host captures connection tokens, reserves both links, timestamps notifications before
forwarding display events to JS, drives a 50 ms watchdog and sends stop actions before publishing
UI snapshots. Ordinary JS reads/writes/disconnects are rejected for reserved links. Machine commands
are spaced by 180 ms, scale commands by 100 ms; GATT completion and protocol receipt are both
required before advancing. A missing stop receipt triggers read-only status verification without
replaying the stop mutation. A bounded start-status loop tolerates delayed machine state updates.

Background entry requests a stop from the native lifecycle handler. The implementation is still
foreground first: there is no foreground service or iOS background execution guarantee, and force
termination can prevent stop delivery. A disconnected or suspended process never silently resumes
an unfinished shot. The prior design remains under ignored
`analysis/common/docs/PREDICTIVE_EXTRACTION_CONTROL_DESIGN.md`.

Build prerequisites, numerical-library choice and validation notes are in
[`native/extraction-core/README.md`](../../native/extraction-core/README.md).

## Reference trace and seed

Blackmirror record 284832 contains 353 samples at 100 ms spacing, ending at 35.3 s and 50.4 g.
At 16 s the yield is 45.4 g with approximately 3 g/s immediately before flow falls; about 5 g arrives
later. This supplies a provisional 1.6 s prior, not a verified stop label. No recorded stop timestamp
or uninterrupted three-second zero-flow interval exists in that trace. The trace remains a replay
fixture and is never automatically used as a successful training shot.

## Causal predictor and RLS

Control flow uses the existing weighted regression over up to 800 ms of accepted weight samples,
requiring four points over at least 300 ms. No additional filter was added. Reported scale flow is
stored separately and used for finalization when available.

Sustained outflow requires three increases of at least 0.05 g, at least 0.3 g net increase and at least
400 ms within a 3.5 s window. Gaps over 1.5 s, non-monotonic timestamps or decreases over 0.05 g
reset the detector. Outflow during pre-infusion is outflow; it does not imply a pump stage. Ambiguous
first-drop delay and total shot time are excluded from the predictor.

The schema-6 model has 32 features, bounded to ±3 after normalization:

- Intercept; recent flow; one-second flow trend; mean flow; whole-shot flow variation; sustained
  outflow duration; yield; sustained-outflow-known flag; first five seconds' mean flow; recent/mean ratio.
- Dose and yield/dose ratio. Dose defaults to 18 g or the previous input; target defaults to twice
  the dose and remains editable. Bean/grind labels are not required: observed trajectories represent
  their effects without claiming that all hydraulic differences are identifiable.
- Machine start/stop/status RTT, scale query RTT, scale interval/jitter, observed receive age, and
  availability flags for stop/query timing. RTT is observed request/response time, not one-way radio latency.
- Pre-infusion availability, enabled state, duration and wait from actual machine readbacks.
- Target and measured temperature, pressure setting code, temperature age, and their availability
  flags. Pressure is a protocol setting code, not measured pressure in bar.

Prediction is `referenceWeight + clamp(coefficients · features, 0, 15 g)`. The initial coefficient
on recent flow is 4.8 after flow/3 normalization, equivalent to 1.6 seconds' residual flow. Other
coefficients start at zero. ndarray performs the 32×32 regularized RLS update with regularization 4,
forgetting factor 0.99 and innovation bounded to ±5 g. Starting coefficients/covariance stay frozen
for a shot; learning changes the next shot only. Incompatible schemas reset the model and preserve
old records.

The predictor estimates all weight from the decision reference to the final stable yield. A separate
`flow * communicationLatency` correction would double count that increment and is not added.
Decision features, latency and machine context are frozen at stop, not reconstructed from later samples.

## Preparation, stop and learning

Preparation is now five machine status queries → five scale battery queries → per-device median
RTT (third sorted value) → automatic tare → extraction start. Each query needs both GATT completion
and a valid matching response, with existing command spacing. Missing/invalid responses or a write
failure abort preparation without taring or starting the machine. The UI has a separate measuring
phase and a preflight-failure message. Tare's five-second deadline starts only after measurement
finishes; preflight has a separate 25-second bound and per-command two-second timeouts.

The medians are fixed machine-status/scale-query features for that shot, not substituted start/stop
RTTs and not an extra `flow * RTT` correction. Start and stop RTTs are measured during their actual
operations. Neither JS command history nor previous native records seed any RTT. The five raw RTTs,
medians and statistic name are saved in `summary.preflightRtt`. OLD_DOUBLE has no query protocol,
so only its machine is probed; scale query RTT stays unavailable and automatic legacy tare remains.

The service binds real connected identities/models/firmware, not caller-supplied model labels. Both
devices must be initialized, idle and available. Automatic tare must receive its protocol receipt
(or legacy GATT completion) and a fresh zero within ±0.2 g after the tare was transmitted before
machine start. A cached zero cannot satisfy this requirement.

Stop is latched once predicted final yield reaches target after measurable outflow, or measured
yield reaches target. The shot never restarts automatically. Dose is restricted to 1–40 g and target
to 1–200 g. Scale staleness over 1.5 s, implausible changes, overload, cup movement, a four-minute
shot limit, connection loss or background entry requests a stop and excludes learning. Post-stop
observation is bounded to 60 seconds. Missing status confirmation remains explicitly unconfirmed.

After verified stop, actual consecutive measurements must show reported flow exactly zero and
weight stable within 0.05 g for 3 seconds. Any nonzero flow or weight change resets the window.
A legacy scale without reported flow uses stable measured weight as a separate fallback. Missing
measurements never count as zero.

The label is `finalStableWeight - weightAtStopDecision`. Learning requires target-driven stop,
stop verification, full stabilization, stop flow at least 0.3 g/s, nonnegative residual and absolute
target error at most 10 g. Manual/fault/background/interrupted shots and the display example do not
train. A learned model is usable only after its record is atomically persisted.

## Storage and UI

Native files live in the app-private `extraction-rust-v1` directory with SHA-256 shot-ID filenames.
They hold summary, accepted samples, raw native packets, receive/process timestamps, reported and
control flow, predictions, frozen decision features/model, machine observations, events and the next
learned model. An ordered I/O queue atomically writes checkpoints every second and at phase changes.
A crash can lose the latest checkpoint interval; app-data clearing/uninstalling removes records.
Unfinished records are read as interrupted after restart. The newest committed trained model for the
same device/model/firmware/sensor/mode key seeds the next shot.

Existing MMKV `espr.extraction.*.v1` history remains readable and merges with native history by ID.
A compatible legacy model seeds the first native shot; later native learned models take precedence.
There is no automatic history eviction.

Dose/target share a row with a small colon. Tare runs automatically before each start. During and
after extraction, live/final yield, flow, prediction, graph, error and learning state remain visible.
Back to setup explicitly dismisses the result; switching tabs keeps it. The header list icon opens
history in a modal with drill-down detail. One synthetic example is display-only and never trained.

The automatic tab remains reachable while disconnected, but its controls, live metrics and graph
are replaced by a connection placeholder until both selected registered devices are ready and
Bluetooth is powered on. The connection button returns to Equipment. Draft inputs and shot state
are retained across this display transition; the history modal remains available offline.

The Blackmirror-style graph overlays yellow (#FBBF24) yield and orange (#FF7A33) flow on a dark
plot with left g/right g/s axes, mm:ss ticks, toggle pills, data dots, inspection and expansion.
Display downsampling never discards stored samples.

## Validation and limits

Rust regression tests cover cached-zero rejection, reply-before-write completion, predictive stop
and learning without JS, lost stop receipt, stale scale, write failure, stop latching, shutdown of a
completed result, fragmented/corrupt frames, unit/sensor conversion and TS numerical parity at 1e-10.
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

1. At start, the native I/O queue loads the newest committed `trainedModel` matching the actual
   machine/scale IDs, models, firmware, selected legacy sensor and extraction mode. A legacy compatible
   model may seed the first native shot. Otherwise Rust constructs its default prior. Dose, target,
   temperature and pressure are features, not separate model partitions.
2. The model is frozen for the shot. Fresh preflight median RTTs are measured before tare/start;
   historical RTT values are not loaded. Each accepted scale notification computes flow, whole-shot
   features and predicted residual once sustained outflow is established. Estimated final yield is
   current yield plus the bounded residual prediction. Reaching predicted target or measured target
   latches stop and freezes the training features at that decision.
3. The native host checkpoints curves, raw packets/timestamps, features, events and the frozen model
   every second and at phase changes. A crash can lose the latest checkpoint interval. UI history
   merges native files and legacy MMKV by shot ID; the synthetic example is never persisted or trained.
4. After verified stop and three seconds of zero reported flow with stable weight, eligible target-driven
   shots perform one RLS update. The label is final stable yield minus decision-time yield. Manual,
   faulted, interrupted or example shots do not train. Other eligibility bounds remain documented above.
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
