# Reduce extraction features to ten and use reported flow for schema 8

Status: superseded by [ADR 0003](0003-restore-trajectory-schema-nine.md), which restores control-flow trend, control-flow/mean ratio and measured temperature while keeping the schema-8 reduction and flow input.

Schema 8 replaces the thirty-coordinate causal predictor with ten coordinates, changes the recent-flow input from the regression control flow to the one-second mean scale-reported flow (with a control-flow fallback), and replaces the steep flow-only prior with an intercept-dominant prior. It is a response to the six release records re-validated on 2026-11-18, not a claim that ten coordinates are identifiable from that sample.

## Context

The schema-7 predictor learned thirty coefficients from a small number of shots. Most coordinates were constant, duplicated, or derived from the same trajectory: RTT and availability flags, flow ratios, early mean flow, flow variation, trend, measured temperature and temperature age. In the six release records, the stop-to-final tail was about `10.32 ± 0.53 g` while stop flow varied from `2.86` to `4.22 g/s`. The old flow prior of `7.5` after `flow / 3` normalization implied 2.5 seconds of residual flow and was outside the observed slope interval. Constant and two-feature baselines therefore beat the deployed RLS in leave-one-out validation.

The scale-reported flow is a more direct measurement of the actual flow at the decision than the 800 ms weighted regression over accepted weights. A one-second mean smooths report noise while staying causal and short enough to respond to a changing flow.

## Decision

Schema 8 uses these ten coordinates, in order:

0. Intercept.
1. One-second mean scale-reported flow, normalized by `3`.
2. Mean flow since sustained outflow, normalized by `3`.
3. Outflow duration, normalized by `30000`.
4. Current yield, normalized by `40`.
5. Dose, normalized by `18`.
6. Pre-infusion time, normalized by `10`.
7. Pre-infusion wait, normalized by `10`.
8. Target temperature, normalized by `100`.
9. Pressure setting code, normalized by `10`.

All coordinates remain bounded to ±3. Missing pre-infusion or machine context maps to zero. The enabled flag is not separate because zero pre-infusion time encodes disabled. Measurement latency, availability flags, ratios, flow variation and trend are still collected in records and diagnostic snapshots; they are not model inputs.

Recent flow uses the mean of accepted `reportedFlow` values in the one second before the decision. The live decision sample is included. At least three values over at least 500 ms are required; otherwise the controller falls back to the existing regression control flow. The fallback keeps scales without a flow report working without changing the feature layout.

The prior is:

- Intercept coefficient `10.3 g`, variance `1.0`.
- Recent-flow coefficient `0.0` after `flow / 3`, variance `4.0`.
- Other coefficients `0.0`, variance `0.2`.

The RLS observation-noise regularization is `0.1`, the forgetting factor remains `0.99`, the innovation clamp remains `±8 g`, covariance normalization remains at a diagonal limit of 10, and the residual output clamp remains `0–15 g`.

## Migration

Schema-6 and schema-7 records are projected onto the ten retained coordinates for full rebuilds. Their stored `stopFeatures` did not contain the one-second reported-flow mean, so replay recomputes it from accepted samples at the recorded decision time; if unavailable, the old control-flow coordinate is retained as a fallback. Records are not rewritten.

Stored schema-6 and schema-7 models reset to the schema-8 prior instead of projecting coefficients. Both the coordinate basis and the recent-flow input changed, and the old catalog was dominated by a 7.5 flow prior and a near-zero intercept. A structural projection would preserve numbers with the wrong meaning. The records remain available, and an explicit retrain rebuilds from the new prior on the projected history. The next committed shot starts from the new prior if no retrain is requested.

## Evidence

The reproducible six-record comparison is kept under ignored `analysis/extraction-data/` with the report at `analysis/extraction-data/reports/2026-11-18-release6.md`. On five valid completed target shots, leave-one-out mean absolute error was:

| Model | LOO MAE |
|---|---:|
| Deployed schema-7 RLS | `1.001 g` |
| Constant mean | `0.570 g` |
| Schema-8 ten-coordinate RLS | `0.503 g` |
| One-second reported-flow ridge | `0.305 g` |

Schema-8 forward chaining, which includes the prior-only first shot, was `0.536 g`; excluding that
first shot it was `0.521 g`. The schema-8 values are validation results from a small sample, not
guarantees. The reported-flow ridge remains a hypothesis because its advantage may not survive a
different bean, basket or machine. The unconfirmed fifth shot is included only as a sensitivity
case in the gold metrics.

## Consequences

- The model is simpler, faster and easier to explain. Speed was not the limiting factor; the control-loop floor from scale interval, stop round trip and watchdog remains roughly `0.6–0.9 g` at the observed flows.
- The effective model starts close to “about 10.3 g remains after stop, with a weak flow correction.” The other eight coordinates can learn only when the data support them because their prior variance is small.
- Old records remain valid evidence, but old learned models are not carried forward. The release catalog's learned-shot count resets until an explicit retrain or the next committed shot.
- If ten valid shots show that mean flow, duration, yield or recipe context adds no stable value, the next schema can shrink further to intercept plus flow (or intercept plus reported flow).
- Adding latency, trend, ratios or availability flags back requires a new schema version and an ADR; they must not be mixed into schema 8 silently.
