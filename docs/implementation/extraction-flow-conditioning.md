# Extraction flow conditioning and canonical flow (schema 10 design)

Status: implemented for [ADR 0005](../adr/0005-unified-weight-conditioning-and-canonical-flow.md).
Automated Rust, TypeScript type and UI tests pass; real BOOKOO/Felicita continuous hardware capture
validation remains pending. This document records the implemented structure, data flow, migration,
and validation status.

## Goals

- Give every supported scale model one weight-conditioning path and one canonical flow definition.
- Keep DOT's observed behavior as the reference: weight on a 0.1 g grid and flow as the positive
  one-second weight difference.
- Preserve the existing automatic settling rule, recording limits, and existing DOT completion
  labels unless a later change explicitly revisits them.
- Make model features consistent across scales and migrate models with an explicit schema bump.
- Keep raw measurements, diagnostic values, and historical records available for audit.

## Non-goals

- Manual "Finish recording" UI and native operation (separate work).
- Configurable flow/weight completion thresholds (separate work).
- Firmware download/OTA analysis or device firmware changes.
- Changing the post-stop two-minute limit, five-minute shot limit, or tare/preflight rules.
- Displaying conditioning diagnostics in the UI.

## Current and target pipeline

Current:

```text
raw BLE -> protocol decode -> weight()
  -> control_flow (800 ms weighted regression)
  -> reported_flow_mean(q)
  -> decision_flow = reported_flow.or(control_flow)
  -> features(index 1 = decision_flow, 10/11 = control_flow)
  -> settling uses raw q == 0 and weight stability
  -> UI chooses reportedFlow or controlFlow
```

Target:

```text
raw BLE packets (preserved in nativePackets/rawSamples)
  -> protocol decode: normalized weight in grams, optional device flow (diagnostic)
  -> idle calibration + stream classifier (once per connection/session)
  -> common weight conditioner:
       passthrough or adaptive stabilized path -> integer deci-grams
  -> conditioned weight (grams view for storage/UI/labels)
  -> canonical flow:
       max(0, Wq(t) - Wq(t - 1 s)) / 1 s on the 0.1 g/s grid
  -> canonicalFlow
  -> settling, summaries, model features, chart/result/history display
```

Raw device-reported flow and the legacy regression flow remain stored as diagnostic/audit fields
and are not used by decisions in new records.

## Weight conditioning

### Internal representation

- Conditioned weight is represented internally as signed integer **deci-grams** (0.1 g units). This
  keeps weight grid operations exact and makes zero-flow comparisons integer comparisons.
- Protocol decoding continues to normalize raw frames to grams (six-digit Felicita grams,
  BOOKOO hundredths, Black Mirror tenths, legacy sensors). The conditioner converts grams to
  integer deci-grams at its boundary.
- Stored `weightGrams` on accepted samples is the conditioned weight converted back to grams for
  JSON compatibility. Raw weight remains in `rawSamples`/`nativePackets` and is never overwritten.
- Canonical flow is computed in deci-grams per second and stored as grams/s (`q_deci / 10.0`) in
  `canonicalFlow` fields.

### Idle classification

After a scale is selected/connected or reconnected, and after automatic tare when available, raw
weight notifications are observed while the scale is idle. Weight notifications continue at rest
for all three families (DOT ~10 Hz, BOOKOO ~10 Hz per reference observations, Felicita continuous
stream), so observation does not require weight change.

Provisional classification criteria:

- minimum observation span: `1000 ms`
- minimum accepted samples: `10`
- grid alignment tolerance per sample: `0.001 g` from the nearest 0.1 g value
- idle span: `max - min <= 0.1 g`
- reversals between adjacent 0.1 g levels: `0..1`

If all criteria pass, mode is **passthrough**. If grid misalignment, larger span, or repeated
reversals are observed, mode is **stabilized**. If there are too few samples or the evidence is
ambiguous, the model fallback is used:

| Model family | Fallback mode |
|---|---|
| Black Mirror DOT/BASIC3/ESPRO | passthrough |
| Felicita Arc/Parallel/Incline | passthrough |
| BOOKOO Themis Ultra/Mini | stabilized |
| OLD_DOUBLE (TES08) | passthrough |

Classification is fixed for the connection once a valid idle window is available. It does not
change during a shot. It is reset on reconnect, unit change, or Felicita precision change. If a
shot starts before classification completes, the fallback mode applies to that shot; the first
valid idle classification may apply to later shots in the same connection, then stays fixed.
The Rust host caches a completed idle decision per scale connection key (scale ID/token, model,
sensor, unit and optional Felicita precision field) across controller instances, so a later shot on
the same connection reuses it. A reconnect token, unit change or model/precision key change starts
a fresh observation window.

The classifier records metrics for diagnostics only (not UI): sample count/span, median sample
interval/jitter, grid alignment ratio, peak-to-peak span, MAD/noise scale, state-change rate, run
lengths, reversal count, chosen mode/source/fallback, and applied conditioner parameters.

### Passthrough path

- Convert raw grams to nearest integer deci-grams with the grid tolerance check already used by
  classification.
- No temporal filter, no extra delay; output must be bit-identical in grams to the raw 0.1 g
  values.
- DOT and clean Felicita streams use this path.

### Stabilized path (adaptive, bounded)

- Measure noise metrics in the idle window: residual distance from 0.1 g grid, peak-to-peak span,
  MAD/standard deviation around the idle median, state-change rate, run-length persistence, and
  sample interval/jitter.
- Choose from safe bounded parameters: odd median window `N` (3..7), confirmation samples
  (1..2, capped at two samples or about 200 ms at 10 Hz), and boundary hysteresis margin `h`
  (clamped to `0 < h < 0.05 g`). The implemented adaptive mapping uses `N=3/5/7` from observed
  run length, reversals, span and MAD; `h=0.01/0.02/0.03 g` from measured MAD; and confirmation
  `1/2` from state-change rate and reversals. The fallback is median-of-3, `h=0.02 g`, one
  confirmation sample. These are provisional and tunable from live capture diagnostics.
- Quantizer update rule from current output level `L` (deci-grams):

  ```text
  estimated = median(last N raw samples) -> candidate deci-gram value
  update up   when candidate >= L + 0.5 + h_deci   (i.e. raw >= L + 0.05 g + h)
  update down when candidate <= L - 0.5 - h_deci   (i.e. raw <= L - 0.05 g - h)
  ```

  with `0 < h < 0.05 g` (adaptive safe range 0.01..0.03 g). The real-valued median candidate is
  compared against this threshold before rounding to the stored integer level. A real 0.1 g step
  always crosses the boundary; a margin of 0.05 g or more is forbidden because it can skip a clean
  0.1 g step.
- Confirmation requires a candidate transition to persist for one or two samples before updating;
  when noise is sustained, the median window or confirmation is increased instead of raising
  hysteresis above the step cap.
- The conditioner never zeroes or replaces flow based on a learned idle envelope. Slow positive
  drips must remain observable; only level-transition noise is stabilized.
- Conditioning is measured in idle/non-extraction periods only and frozen during an extraction.
  Real drips are never used to train the noise classifier.

### Initialization guard after tare

After an automatic tare command completes and until extraction actually starts, the controller
checks each fresh valid raw scale weight against the tare-zero baseline and the previous idle
sample. A weight magnitude of at least `1 g` or a change of at least `1 g` triggers an automatic
tare retry without surfacing an error, sharing the bounded limit of three retries. Pre-tare frames
still in flight after transport completion for OLD_DOUBLE, BOOKOO and Felicita use this same retry
path instead of faulting immediately. Black Mirror DOT uses the same bounded guard and retry path
even though its tare is protocol-acknowledged. If a change of at least `1 g` still occurs after the three
retries, or the machine Start command has already been transmitted, the session faults with
`initializationFailed`. The pending initialization commands are cleared, the machine Start command
is not transmitted when still preparing, no samples are trained, and any raw packets already
received stay in the record. If a pre-start machine query is already in flight, it remains owned
until completion and the controller retries tare without enqueueing Start. Deviations smaller than
`1 g` keep the existing zero-confirmation/tare-retry behavior. `initializationFailed` is included in
the typed extraction reasons and localized UI reason text.

## Canonical flow calculation

At each accepted weight sample at monotonic time `t` (inside extraction, with conditioning
already applied):

1. Find the accepted sample whose timestamp is nearest to `t - 1000 ms`.
2. Require its time offset to be within the allowed tolerance. Initial rule:
   `max(300 ms, 1.5 * median sample interval)`. If none exists within tolerance, return
   `canonicalFlow = None`.
3. During the first second after extraction start, use the tare-zero baseline: `Wq(t-1s) = 0.0`.
4. Compute `q_deci = max(0, Wq_deci(t) - Wq_deci(t-1s))` (deci-grams per second = 0.1 g/s units).
5. Store `canonicalFlow = q_deci / 10.0` g/s. `q_deci == 0` is the exact zero-flow condition.

Rules:

- Missing/stale samples never become zero flow; `None` does not advance settling and does not
  satisfy `q == 0`.
- The existing stale-scale guard (`1.5 s` without fresh data requests stop) remains unchanged.
- Interpolation is not performed in the initial design; nearest-sample selection keeps the
  unit grid exact. Controller-side diagnostics can record timing offsets for later tuning.
- DOT's host-computed canonical flow is intentionally authoritative; device-reported flow remains
  available for comparison. Replay shows DOT completion labels/times unchanged on all 32 completed
  target records; the remaining timing differences affect features only slightly and are absorbed
  by schema-10 retraining.

## Consumers and data model

New/updated fields (optional/default-compatible for older records):

- `Sample.canonicalFlow: Option<f64>`: canonical flow for the sample.
- `Sample.weightGrams`: conditioned weight for new records; raw values remain in raw samples.
- `Sample.reportedFlow: Option<f64>`: raw device flow, diagnostic only.
- `Sample.controlFlow: Option<f64>`: legacy 800 ms regression flow, diagnostic/compat only.
- `Summary.canonicalFlow` and `Summary.canonicalFlowMean`: current canonical flow and the recent
  one-second mean; `Summary.stopCanonicalFlow` freezes the stop-decision canonical flow. Legacy
  `Summary.controlFlow`, `reportedFlowMean`, `decisionFlow`, `stopFlow` and `stopDecisionFlow`
  remain populated for diagnostic compatibility.
- `Summary.conditioning`: diagnostic object with `mode` (`passthrough` / `stabilized` /
  `unknown`), `source` (`idle` / `fallback` / `pending`), `fallback`, `locked`, `idleMetrics`
  (sample count/span, interval and jitter, alignment ratio/counts/residual, span, MAD, state
  changes/rate, reversals, max run length), `parameters` (`medianWindow`, `hysteresisGrams`,
  `confirmationSamples`) and `flow` (`windowMs`, `medianIntervalMs`, `toleranceMs`,
  `availableCount`, `missingCount`). Stored as data only; no UI surface.

Consumers switch to canonical values:

- Settling: `canonicalFlow == 0`, conditioned-weight stability `<0.05 g` for `3000 ms`; existing
  two-minute post-stop and five-minute limits unchanged.
- Labels: `finalGrams`, `errorGrams`, target progress, result/history charts and summaries use
  conditioned weight and canonical flow. Raw weight is retained in raw samples and displayed only
  in the two live raw locations (Equipment scale weight and automatic-extraction header scale
  weight, both formatted with `.toFixed(1)`).
- Model: all flow features use canonical flow (section below).
- UI: chart/result/live extraction flow use `canonicalFlow`; old records without it retain
  `reportedFlow ?? controlFlow` display fallback. Strongly-typed clients add optional
  `canonicalFlow` fields and prefer it for new records.

## Model schema 10 and history migration

### Feature definitions

Model version becomes `10`; `N` remains `13`. All flow-derived coordinates use canonical flow:

1. Intercept.
2. One-second mean of canonical flow, normalized by `3`.
3. Mean flow since sustained outflow (existing definition; derived from weight/outflow).
4. Outflow duration, normalized by `30000`.
5. Current yield (conditioned weight), normalized by `40`.
6. Dose, normalized by `18`.
7. Pre-infusion time, normalized by `10`.
8. Pre-infusion wait, normalized by `10`.
9. Target temperature, normalized by `100`.
10. Pressure setting code, normalized by `10`.
11. Canonical-flow trend over at least one second, normalized by `3`.
12. Canonical-flow/mean ratio (`canonical / mean - 1`).
13. Measured temperature, normalized by `100`.

All coordinates remain bounded to ±3; missing canonical flow maps affected flow coordinates to
zero using the same missing-value policy. RLS hyperparameters remain regularization `0.1`,
forgetting `0.99`, innovation clamp `±8 g`, covariance normalization limit `10`, residual output
clamp `0–15 g`.

### Migration and seed

- `MODEL_VERSION = 10`. Stored schema 6–9 models fail version validation and reset to the schema-10
  default.
- Records are immutable. On history replay/rebuild, schema-9 and earlier records recompute affected
  flow features from stored accepted weight samples at `stopElapsedMs` (or the existing decision
  timestamp): canonical flow is reconstructed with the conditioning/flow rules; other features
  remain unchanged. `finalGrams` labels are not recomputed because the completion rule and
  conditioned 0.1 g grid reproduce the old target completion times/weights; record files are never
  rewritten.
- The schema-10 default model was built offline by replaying the 33 eligible archived DOT records
  from the neutral prior (10.3 g intercept; covariance diagonal 0.2 with intercept variance 1.0
  and recent-flow variance 4.0) under the new canonical-flow feature definitions, then retrained
  for the 3-second zero-flow hold. Records that already contain at least 3 seconds of terminal
  stable zero-flow data are used as-is; the existing eligible records ended at the former
  2.5-second hold, so their terminal zero-flow windows were extended by a fixed-seed simulation
  of the observed late-tail drip distribution (exponential hazard fitted to stable-zero runs
  starting in the final 15% of the post-stop tail; empirical 0.1/0.2 g drip increments; 200,000
  simulations per shot averaged into the expected label). The resulting coefficients, covariance
  and `learnedShots=33` are embedded in `math.rs` with provenance hashes: eligible ID list SHA-256
  `cd8dd4010d7c090be800f9422416a30140f3d154b4f33d2422f84a70a5e1ea5f`, archived canonical record
  payload SHA-256 `85e320154fe15c878b4cb685c76a3ebf29d40528b2abb057a78b8e1a983bc843`, and extended
  label payload SHA-256 `496028eb9a5621df9821a27025ab67bdd98d3e040ce3bdf572ac7a257dda0c2e`.
  Eligibility follows the current live/history rules and was verified against the independent
  schema-9 replay script set. See [ADR 0006](../adr/0006-three-second-settling-and-extended-seed.md).
- Replay of schema-9 and earlier records reconstructs conditioned weights and canonical flow from
  stored accepted samples using the model fallback conditioner (`BOOKOO` stabilized, other models
  passthrough) and the record's extraction start time when present. The local store contains only
  DOT records; any future non-DOT historical catalog should be audited with the same replay.
- Historical schema-9-and-earlier records keep their original on-disk values and old chart/display
  fallback; no files are modified by migration.

## Robustness, failure, and diagnostics

- Idle classification/adaptive conditioning samples are collected only before extraction (idle
  windows); no mid-shot parameter updates.
- Any missing canonical-flow sample yields `None`; settling does not advance. Stale stream handling
  remains the existing stop path.
- If classification has insufficient evidence, model fallback modes apply for that shot and are
  recorded; diagnostics identify fallback usage.
- Invalid/finite guards for raw weights and protocol frames remain in place. Overload/cup-moved/
  stale-scale faults are unchanged.
- Summary diagnostics should make it possible to audit a real shot without UI noise: mode,
  fallback, observed noise metrics, chosen parameters, calibration timestamps, median interval,
  flow window tolerance, and canonical-flow availability counts.

## Test and validation plan

### Unit / property tests

- Integer deci-gram conditioner: round-trip conversion, exact grid behavior, no step skipping for
  clean 0.1 g inputs with any allowed `h < 0.05 g`, median window bounds, hysteresis direction
  transitions, confirmation behavior.
- Idle classifier: passthrough for clean aligned stream, stabilized for non-grid noise and boundary
  reversals, insufficient-sample fallback, fixed-for-session/latch behavior, reset triggers.
- Canonical flow: nearest-sample 1 s window, missing-sample `None`, timing tolerance boundary,
  first-second tare baseline, exact integer zero, 0.1 g/s grid, stale guard unchanged.
- Adaptive parameter selection bounded to safe ranges; no flow masking; noise estimate untouched
  during extraction.
- Model feature definitions: indices 1/10/11 use canonical flow; missing flow handling; bounded
  features.
- Schema-10 projection/replay: recompute affected features from stored samples; immutable record
  files; schema-9 model reset; neutral-prior seed generation parity.
- Settling regression: 32 completed DOT target records replay with unchanged completion time and
  `finalGrams`; missing flow never completes.

### Integration / UI

- JSON/TS types include `canonicalFlow` and diagnostics; old records without it render via legacy
  fallback.
- New-record chart/result/history uses canonical flow and conditioned weight; the two agreed raw
  weight displays keep raw `weightGrams.toFixed(1)`.
- Session/native tests cover auto-detection/fallback before first shot, mode persistence across
  shots, reset on reconnect/unit/precision, and schema-10 save/resume.

### Hardware validation (required before claiming real-device accuracy)

- Capture continuous raw streams for BOOKOO Themis Ultra/Mini and Felicita Arc/Parallel/Incline in
  addition to existing DOT records. Record `weightRaw` centigram residues, sample interval/jitter,
  `weightRaw % 10` distribution, idle/loaded noise persistence, and mode classification diagnostics.
- Verify conditioned weight/flow against device display and raw values; verify `q == 0` intervals,
  completion times/labels, and schema-10 feature distributions per scale model. Synthetic parser
  tests and the issue #56 anecdotal report are not hardware validation.

## Implementation status and order

1. Rust `conditioning.rs` deci-gram conditioner, idle classifier, adaptive bounded parameters,
   canonical-flow tracker and replay helpers are implemented with unit tests.
2. `control.rs` now links idle observation/classification, the cached per-connection decision,
   conditioned sample weights, canonical-flow decisions/settling, summary diagnostics, raw
   preservation and the post-tare `initializationFailed` guard.
3. Schema-10 feature definitions, version reset, history replay and the schema-10 seed are
   implemented; independent NumPy feature/prediction/learning parity passes.
4. Mobile types, localization, live/result flow selection, chart geometry and dev/example records
   consume canonical flow; legacy fallback tests cover schema-9-and-earlier records.
5. Remaining validation: calibrate/review adaptive parameters with real BOOKOO/Felicita raw
   captures; manual "Finish recording" and configurable completion thresholds remain separate
   follow-ups.
