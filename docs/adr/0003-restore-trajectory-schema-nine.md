# Restore control-flow trend, flow ratio and measured temperature for schema 9

Status: superseded for the default initial-model values by
[ADR 0004](0004-seed-initial-model-from-release-catalog.md), which seeds the schema-9 default from
the release learned catalog. The schema-9 feature coordinates and RLS hyperparameters remain current.

Schema 9 keeps the schema-8 reduction to an intercept-dominant predictor and adds back three
schema-7 coordinates: control-flow trend, control-flow/mean ratio and measured temperature. The
recent-flow input remains the one-second mean scale-reported flow with a control-flow fallback.

## Context

Schema 8 removed twenty of the thirty schema-7 coordinates, including trend, ratio and measured
temperature. The release-six validation showed that most of the removed coordinates were constant,
derived or diagnostic, but trend and measured temperature have a plausible independent physical
effect. The ratio is derived from flow and mean, yet it can represent trajectory shape that a
linear level-only model cannot. The user asked to restore these three specific coordinates as a
controlled experiment.

With five valid shots, no model can identify thirteen independent effects. The goal is therefore to
keep the useful hypotheses in the feature vector while preserving the strong shrinkage that gave
the schema-8 accuracy improvement.

## Decision

Schema 9 uses thirteen coordinates, in order:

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
10. Control-flow trend over at least one second, normalized by `3`.
11. Control-flow/mean ratio (`control / mean - 1`).
12. Measured temperature, normalized by `100`.

The trend and ratio intentionally use the regression control flow, matching the schema-7 definitions
that the user asked to restore. Recent flow still uses scale-reported flow, with the control-flow
fallback when the scale does not report it. All coordinates remain bounded to ±3. Missing control
flow or context maps the affected coordinate to zero.

The prior remains:

- Intercept coefficient `10.3 g`, variance `1.0`.
- Recent-flow coefficient `0.0` after `flow / 3`, variance `4.0`.
- Other coefficients `0.0`, variance `0.2`.

The RLS observation-noise regularization remains `0.1`, the forgetting factor `0.99`, the
innovation clamp `±8 g`, covariance normalization at a diagonal limit of 10, and the residual output
clamp `0–15 g`.

## Migration

Schema-6 and schema-7 records already contain the three restored coordinates, so their frozen
features project directly onto schema 9. Recent flow is recomputed from accepted samples at the
decision. Schema-8 records contain only the ten schema-8 coordinates; their control-flow trend,
control-flow/mean ratio and measured temperature are recovered from accepted samples and decision
context. Records are not rewritten.

Stored schema-6, schema-7 and schema-8 models reset to the schema-9 prior. The coordinate set
changed, and the old catalogs either used a different flow input or lacked the restored terms. An
explicit retrain rebuilds from the new prior on projected history; otherwise the next committed
shot starts from the prior.

## Evidence

On five valid completed target shots, leave-one-out mean absolute error was:

| Model | LOO MAE | Forward MAE |
|---|---:|---:|
| Deployed schema-7 RLS | `1.001 g` | `1.283 g` |
| Constant mean | `0.570 g` | — |
| Schema-8 ten-coordinate RLS | `0.503 g` | `0.536 g` |
| Schema-9 thirteen-coordinate RLS | `0.506 g` | `0.525 g` |

The restored terms did not materially change leave-one-out accuracy at five shots; forward chaining
improved slightly. The large gain came from the schema-8 reduction and the reported-flow input, not
from adding three more coefficients. Trend and measured temperature remain hypotheses: measured
temperature was constant at 92°C in the five valid shots, so its coefficient is not identified.

An all-six retrain that includes the opted-in unconfirmed shot gives intercept `9.842`, recent-flow
`1.223`, trend `0.002`, ratio `0.338`, measured temperature `-0.088`, and in-sample predictions
`10.235–10.485 g`.

## Consequences

- The model is still effectively “about 10.3 g remains after stop, with a weak flow correction.”
  The other eleven coordinates are strongly shrunk and cannot dominate five-shot data.
- Trend remains a noisy control-flow derivative; if it proves useful, the next revision should
  compare it with a reported-flow slope over a two-to-three-second window.
- Measured temperature can learn only when the data contain meaningful temperature variation. Until
  then it is nearly collinear with the intercept.
- Removing these terms again or adding latency/RTT requires a new schema version and ADR.
- The ten-valid-shot checkpoint remains the decision point for a two-feature intercept-plus-flow
  model or the reported-flow ridge.
