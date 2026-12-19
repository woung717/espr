# Unify weight conditioning and DOT-equivalent canonical flow for schema 10

Status: accepted and implemented in
[extraction flow conditioning](../implementation/extraction-flow-conditioning.md); real
BOOKOO/Felicita hardware capture validation remains pending. This ADR supersedes the mixed flow
inputs in [ADR 0003](0003-restore-trajectory-schema-nine.md) and resets the schema-9 initial-model
override in [ADR 0004](0004-seed-initial-model-from-release-catalog.md).

## Context

Automatic extraction currently mixes three flow definitions:

- `reported_flow` arrives from the scale on some models (Black Mirror DOT/BASIC3/ESPRO and
  BOOKOO); OLD_DOUBLE and Felicita do not report it.
- `control_flow` is an 800 ms weighted regression over accepted weight samples.
- `reportedFlowMean` is a one-second mean of scale-reported flow, falling back to `control_flow`
  for the model's recent-flow feature.

Consumers use different inputs. Settling requires the raw reported flow to be exactly `0.0` when
present, and only checks weight otherwise. Model feature index 1 uses reported flow while feature
indices 10 and 11 use regression control flow. UI and chart code choose reported flow first when it
exists. The result is scale-dependent completion behavior, different final-yield labels, and
scale-dependent model inputs.

Black Mirror DOT records show that its native reported flow is effectively the positive increase
of its 0.1 g weight over one second:

```text
q(t) = max(0, W(t) - W(t - 1 s)) / 1 s
```

Across 31,222 active samples in 50 local DOT records, a ten-sample lag approximates this formula
with 95.1% exact matches and p99 error 0.2 g/s; one-second interpolation gives a median error of 0
and p90 error of 0.056 g/s. The one-second mean of the computed flow differs from the recorded
decision-point recent-flow feature by p90 0.03 g/s and at most 0.09 g/s. Replaying settling with
the computed flow leaves completion time and `finalGrams` unchanged on all 32 completed target DOT
shots.

For BOOKOO and Felicita, public evidence only establishes the wire encoding and isolated hardware
captures; continuous raw pour captures are not available. BOOKOO frames encode hundredths of a gram,
but product specifications state 0.1 g accuracy, and a public Home Assistant issue reports idle
sample jitter (an anecdotal user report, not a raw dataset). Felicita grams are encoded as six ASCII
digits scaled by 100, while its product/manual division is 0.1 g and models provide a precision
toggle. Conditioning must therefore be adaptive and observable rather than hard-coded by brand.

## Decision

1. **One canonical flow for every scale model.** Canonical flow is the DOT-equivalent positive
   one-second weight difference, computed from conditioned weight for DOT/BASIC3/ESPRO, OLD_DOUBLE,
   BOOKOO, and Felicita alike. Raw device-reported flow remains stored as diagnostic data only.
2. **Conditioned weight is the single weight data path.** A common conditioner produces integer
   deci-gram (0.1 g) weights. Every non-raw consumer uses conditioned weight: canonical flow,
   settling weight stability, `finalGrams`, extraction errors, chart/result labels, and model
   features. Raw weight remains in raw samples/packets and is used only by the two live displays
   agreed for raw presentation (Equipment scale weight and the automatic-extraction header scale
   weight, both formatted with `.toFixed(1)`).
3. **Idle stream classification and adaptive stabilization.** After connection/tare, idle raw
   samples determine whether the stream is already clean on the 0.1 g grid (`passthrough`) or needs
   the stabilized conditioner. Classification is fixed for the connection until reconnect, unit
   change, or Felicita precision change; a shot never changes mode. Before classification, the
   model defaults are DOT passthrough, BOOKOO stabilized, and Felicita passthrough. Idle metrics and
   the classification are stored in summary diagnostics only, not displayed in the UI.
4. **Stabilized conditioning is measured, bounded, and non-destructive.** Idle samples measure
   grid alignment, weight span, MAD/noise scale, state-change/run persistence, reversals, and sample
   cadence. Those measurements choose an odd median window (3..7), a small hysteresis margin around
   rounding boundaries, and confirmation samples capped at two samples (~200 ms at 10 Hz). The
   median is compared as a real-valued deci-gram candidate before converting the output to an
   integer level. Hysteresis is strictly less than the 0.05 g rounding margin to the next 0.1 g
   level, so clean 0.1 g steps are never skipped. Persistent noise is handled by the median window
   or confirmation rather than raising hysteresis above the cap. The conditioner never masks flow
   by zeroing samples inside a learned idle envelope and never discards raw data. The initial
   fallback is median-of-3, 0.02 g hysteresis and one confirmation sample; diagnostics are recorded
   for later tuning from real captures.
5. **Flow calculation rules.** At each accepted sample, use the conditioned weight nearest to
   `t - 1 s`; if that sample is outside the allowed timing tolerance, canonical flow is `None`
   (missing flow never counts as zero flow or advances settling). During the first second after
   extraction start, use the tare-zero baseline. All flow values stay on the integer 0.1 g/s grid;
   `q == 0` is an exact integer comparison. Existing stale-scale guards remain.
6. **Settling behavior is unchanged.** Completion still requires `canonicalFlow == 0` plus
   conditioned-weight stability `< 0.05 g` for 2.5 s. The post-stop two-minute limit and five-minute
   shot limit remain. Manual "Finish recording" and configurable thresholds are separate work.
   (Superseded to a 3 s settling window and retrained seed by
   [ADR 0006](0006-three-second-settling-and-extended-seed.md).)
7. **All flow-derived model features move to canonical flow, with schema 10 and retraining.**
   Model version becomes 10 (13 features remain). Feature index 1 uses the one-second mean of
   canonical flow; indices 10 and 11 use canonical flow for trend and ratio. Existing schema-9
   models reset. Stored records are not rewritten: history replay/rebuild recomputes the affected
   flow features from stored samples at the decision time, while stored `finalGrams` labels stay
   unchanged. A schema-10 default seed is built by replaying eligible existing DOT records from a
   neutral prior, with provenance recorded.
8. **Explicit compatibility fields.** Samples and summaries gain an explicit `canonicalFlow`
   concept. Existing `reportedFlow`, `controlFlow`, `reportedFlowMean`, and stop/decision fields
   remain for diagnostics and legacy-history compatibility, but no production decision, model
   input, chart, or result logic reads them for new schema-10 records. Schema-9 and earlier history
   keeps its old display fallback and is not modified.
9. **Initialization guard after tare.** During the idle phase after a successful tare and before
   extraction starts, a fresh valid raw weight with magnitude at least 1 g relative to the tare-zero
   baseline or a change of at least 1 g from the previous idle sample faults automatic extraction
   with the dedicated `initializationFailed` reason. The machine Start command is not sent and no
   model learning occurs. Smaller zero-tolerance deviations retain the existing bounded tare-retry
   behavior.

## Evidence and validation expectations

- Replaying computed flow on 32 completed DOT target shots reproduces the old completion time and
  `finalGrams` exactly under the unchanged settling rule.
- Removing flow-ratio and control-flow-trend features from schema-9 retraining did not degrade
  prediction in the 26-shot replay (recent-15 MAE 0.727 to 0.693 g, within sample noise); those
  features contributed about 0.7% of absolute prediction terms. Changing their inputs without
  retraining would shift predictions, so schema 10 retraining is mandatory.
- Existing schema-9 records are projected to schema-10 features by replay; old files remain
  immutable.
- Real BOOKOO/Felicita continuous captures are still required to validate the adaptive conditioner
  parameters, per-scale feature distributions, and completion behavior. Synthetic parser tests and
  the issue #56 user report are not a substitute for hardware validation.

## Consequences

- All four scale families produce the same flow semantics and model feature definitions; DOT's
  existing behavior is the reference, with a small timing difference from host-side flow
  recomputation absorbed by schema-10 retraining.
- The schema-10 migration requires replaying existing eligible records and shipping a newly
  trained seed model; schema-9 catalogs are reset.
- The original long-settling problem is not solved by this ADR: conditioning removes artificial
  jitter where present, but real intermittent drips can still hold settling until the existing
  timeout. Manual finish and threshold configuration remain separate decisions.
- The adaptive conditioner adds idling diagnostics, fixed-point weight handling, and a small
  amount of code complexity in exchange for scale-independent, auditable behavior.
