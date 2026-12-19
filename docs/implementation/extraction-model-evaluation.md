> Historical evaluation: schema 10 replaces the flow input definitions with one canonical flow and re-seeds/resets models as described in [ADR 0005](../adr/0005-unified-weight-conditioning-and-canonical-flow.md).

# Extraction model evaluation plan

Status: schema 9 was applied on 2026-11-18 after re-validating the six release records. It keeps the
schema-8 reduction and restores three interpretable trajectory terms: control-flow trend,
control-flow/mean ratio and measured temperature. Recent flow remains the one-second mean
scale-reported flow, and the model remains intercept-dominant with weak flow. Broader model
comparison is still deferred until roughly ten valid learned shots are available. This document
preserves the diagnosis, synthetic comparison and evaluation protocol so the next decision can be
made from real records instead of repeating the analysis.

## Current model and settings

Schema 9 uses thirteen features, normalized to roughly ±3, and predicts:

```text
referenceWeight + clamp(coefficients · features, 0, 15 g)
```

The coordinates are intercept, one-second mean scale-reported flow, mean flow since sustained
outflow, outflow duration, current yield, dose, pre-infusion time, pre-infusion wait, target
temperature, pressure setting, control-flow trend, control-flow/mean ratio and measured temperature.
Measurement latency, availability flags and near-constant diagnostics remain in the raw records but
are not model inputs. Recent flow falls back to the regression control flow when the scale does not
report flow.

Schema-6 and schema-7 records replay by projecting their frozen features onto schema 9 and
recomputing recent flow from accepted samples at the decision. Schema-8 records recover the three
restored coordinates from samples and decision context. Stored older-schema models reset to the
schema-9 prior because the coordinate set changed; record files remain immutable. See
[ADR 0003](../adr/0003-restore-trajectory-schema-nine.md) and the
[two-shot feature contribution audit](extraction-feature-influence.md), which documents the
historical schema-7 layout.

As of 2026-11-18 the deployed RLS update uses observation-noise regularization `λ = 0.1`,
forgetting factor `0.99`, innovation clamp `±8 g`, and covariance normalization when a diagonal
entry exceeds 10. The initial/default model now uses the exact coefficients, 13×13 covariance and
`learnedShots=33` from the release app's learned schema-9 catalog instead of the original `10.3 g`
intercept prior (variance `1.0`; flow coefficient `0.0`, variance `4.0`; other diagonal `0.2`). This
initial model applies when a model key has no compatible catalog entry. See
[automatic-extraction.md](automatic-extraction.md) and
[ADR 0004](../adr/0004-seed-initial-model-from-release-catalog.md) for the full lifecycle.

The diagnosis and simulation below were produced **before** schema 9, when the deployed values were
`λ = 4`, innovation clamp `±5 g`, and prior flow coefficient `4.8` (1.6 seconds). They remain as
historical evidence for the reduction decision; the current validation is the six-record re-run in
`analysis/extraction-data/reports/2026-11-18-release6.md` (private, ignored).

## Initial one-shot rebuild check (2026-11-14)

The explicit model rebuild on 2026-11-14 used one eligible target shot with a 33.8 g stop weight,
43.8 g final yield, 10.0 g training residual and 38.0 g target (5.8 g overshoot). The catalog reported
`trainedShots: 1`, `excludedShots: 0` and `modelCount: 1`. The resulting schema-6 model has one
learned shot, intercept `0.0681`, recent-flow coefficient `8.2151`, and a symmetric covariance with
diagonal entries from `0.194` to `1.307`.

Replaying the same frozen `stopFeatures` and label from the prior (`7.5` flow, `2.0` flow variance,
`0.2` other variance) with `λ = 1`, clamp `±8 g` and forgetting `0.99` reproduces every coefficient
and covariance entry to within `2e-15`. The update innovation was 2.127 g, so the clamp did not
saturate, and covariance normalization did not trigger. Applied in-sample after the update, the
rebuilt model predicts 43.459 g against the 43.800 g actual (-0.341 g). The previous live model,
trained with the old prior and hyperparameters, predicts 41.363 g for the same shot (-2.437 g).

This confirms the rebuild pipeline, frozen-feature use and arithmetic. It is **not** a validation of
future-shot accuracy: the result is in-sample and one shot cannot separate model quality from that
shot's residual scale. The record keeps its old embedded `trainedModel` because records are
immutable; the rebuilt model in `models/state.json` is the active catalog entry for the next shot.

## Why ten shots is the next checkpoint

- Thirty-two features cannot be identified from ten shots. Recent flow, mean flow, early-five-second
  mean, ratios and variance are strongly correlated, so the update effectively learns only a few
  directions.
- In the pre-update one-shot live model, recent flow explained 5.71 g of the 7.56 g predicted
  residual. Most other features contributed corrections around ±0.1 g. The model is therefore
  effectively a first-order flow model plus small residual corrections.
- Ten shots is still a small sample. Dimensionality reduction, a stronger prior and a robust or
  uncertainty-aware update take precedence over flexible models such as Gaussian processes,
  boosting or neural networks.

## Pre-update diagnosis

| Observation | Pre-update value | Implication |
|---|---:|---|
| Regularization | `λ = 4` | Too strong for ten shots. Synthetic MAE improved from 0.92 g to 0.75 g when `λ` was lowered to the 0.1–1 range. |
| Forgetting factor | `0.99` | Half-life is about 69 shots, so the model is effectively stationary at ten shots. |
| Innovation clamp | `±5 g` | The first update residual (4.96 g) sat at the boundary. Residuals above 10 g would learn slowly. |
| Covariance normalization | Diagonal limit 10 | Rarely active at ten shots; keep it as a safety bound, not as adaptation. |
| Prior flow coefficient | `4.8` (1.6 s) | The recent shot's residual was 10 g at a 3.15 g/s stop flow, implying about 3.18 s. The learned model implied about 2.40 s and still underpredicted. |
| Intercept penalty | Included in `λ` | Intercept shrinkage is arbitrary; excluding or centering it is preferable. |

## Synthetic ten-shot comparison

These numbers are **not evidence about production accuracy**. They come from a synthetic scenario:
10,000 held-out-like shots were generated by perturbing flow, trend and dose around the most recent
shot's `stopFeatures`, with 80 repetitions, 0.8 g residual noise and a noise floor around 0.64 g. The
scenario assumes that the residual is explained by flow, trend and dose, which is exactly what real
data must test.

| Model, trained on 10 shots | MAE | Note |
|---|---:|---|
| Current 32-feature RLS (`λ = 4`, `f = 0.99`) | 0.92 g | Pre-update baseline |
| 32-feature RLS (`λ = 0.1`, `f = 0.97`, normalization removed) | 0.75 g | Hyperparameters only |
| 3-feature ridge (intercept, flow, trend) | 0.72 g | Reduced dimension |
| 4-feature ridge (plus yield) | 0.72 g | |
| 6-feature ridge (plus mean flow, dose) | 0.72 g | |
| 2-feature ridge (intercept, flow) | 0.81 g | Flow alone explains much of the residual |
| EMA bias | 1.21 g | Baseline |
| Pre-update one-shot live model | 2.44 g | Reference, not a ten-shot result |

The main signal is that tuning `λ` alone may recover much of the gap, while reducing to 3–6 features
improves accuracy, stability and interpretability together. The plateau in the ridge rows suggests
that additional features add little in this synthetic distribution.

## Candidate order

1. **Three-to-six-feature Bayesian linear regression with a robust likelihood.** Candidate features
   are intercept, `flow / 3`, `trend / 3`, `yield / 40`, `duration / 30000` and `dose / 18`. Use a
   Student-t likelihood or Huber loss for outliers. RLS is mathematically close, but a posterior
   predictive distribution enables uncertainty-aware stopping. Stop at a 70–80th percentile rather
   than the mean; the most recent shot overshot by 5.8 g, so this may matter more than a small MAE
   gain.
2. **Physics-based tail model.** Estimate `residual ≈ q_stop * τ + baseline` with one to three
   parameters. Record `τ = residual / q_stop` for every shot to see whether `τ` is stable or varies
   with flow and trend. Ten shots support one to three physical parameters far better than 32
   coefficients. Replacing the 1.6 s prior with a machine/mode empirical prior of 2.5–3.5 s is part
   of this option.
3. **Hierarchical Bayesian / partial pooling.** Models are currently separated by `modelKey`
   (hotExtraction, onlyExtraction, machine and scale). Share tail time and the flow coefficient
   across keys while keeping intercepts per key. This is especially useful while each mode has only
   one shot, because it increases the effective sample size.
4. **Gaussian process over low-dimensional features only.** A 10×10 covariance is easy to compute
   and provides good uncertainty estimates, but kernel hyperparameters are hard to learn at ten
   shots and the Rust implementation and explanation cost are high. Consider it only after reducing
   to three to five features and observing nonlinearity.

Avoid for now:

- Random forest, gradient boosting and neural networks: overfitting, no calibrated uncertainty and
  unnecessary deployment complexity at this sample size.
- Contextual bandits or reinforcement learning: stop is a one-step prediction problem, not a
  sequential exploration problem.

## Hyperparameter recommendations

| Parameter | Applied in schema 9 | Next check |
|---|---|---|
| Regularization `λ` | `0.1` | Re-test 0.03–0.1 with nested LOOCV/forward chaining after ten valid shots. |
| Forgetting factor | `0.99` | Keep at ten shots; move to 0.97–0.99 or change detection only after drift is confirmed. |
| Innovation clamp | `±8 g` | Prefer Huber/Student-t later; keep the clamp while the sample is small. |
| Covariance normalization | Diagonal limit 10 | Keep as a safety bound. |
| Prior flow coefficient | `0.0`, variance `4.0` | Re-estimate after ten shots; do not return to the old `7.5` prior. |
| Prior intercept | `10.3 g`, variance `1.0` | Re-estimate per machine/mode when more keys have data. |
| Output clamp | `0–15 g` | Monitor saturation; consider 0–25 g or a dose-dependent bound only if real residuals require it. |
| Feature count | `13` | Compare with 2–6 features after ten valid shots; trend and measured temperature are now present as hypotheses, not proven effects. |

## Evaluation protocol

1. Export the learned-shot records and the authoritative `models/state.json`. Use only records with
   `learningApplied` and no learning-exclusion reason.
2. Run forward-chaining validation in deployment order: train on shots 1–5, predict 6; train on 1–6,
   predict 7; and so on.
3. Run leave-one-shot-out cross-validation. With ten shots this is ten folds; select
   hyperparameters inside each fold rather than on the full set.
4. Report MAE, RMSE, P90 absolute error, bias, target-overshoot rate, stop-time error and 80%
   interval coverage. Accuracy alone can hide the overshoot behavior that users notice.
5. Compare schema-9 RLS, a two-feature intercept-plus-flow model, 3–6-feature ridge/Bayesian
   regression, the physics tail, a hierarchical model and the EMA baseline.
6. Validate on real physical shots. Replay verifies feature calculation, not closed-loop stop
   accuracy.
7. Record bean, grind, dose, basket, machine, scale, mode and pre-infusion with each shot. Model keys
   currently omit bean and grind, so plateau resets after a condition change cannot be analyzed
   without this metadata.

## Decision

Schema 9 is applied as the next controlled experiment. It keeps thirteen coordinates, uses the
one-second reported-flow mean with a control-flow fallback, restores control-flow trend,
control-flow/mean ratio and measured temperature, starts from a 10.3 g intercept and a weak
zero-mean flow prior, and lowers observation-noise regularization to 0.1. This is a statistically
motivated reduction, not a claim that thirteen coordinates are identifiable from five shots. The
six-record re-run gave the following leave-one-out mean absolute errors: current schema-7 RLS
`1.001 g`, constant mean `0.570 g`, schema-8 ten-coordinate RLS `0.503 g`, schema-9 thirteen-
coordinate RLS `0.506 g`, and one-second reported-flow ridge `0.305 g`. The last value remains a
hypothesis, not a deployment choice.

The three restored terms did not change leave-one-out accuracy materially at five shots
(`0.503 g` to `0.506 g`), but forward chaining improved from `0.536 g` to `0.525 g` and the terms
remain available for future data. The large gain came from the schema-8 reduction itself:
schema-7 leave-one-out was `1.001 g` and forward chaining was `1.283 g`.

After roughly ten valid shots:

- Re-run forward chaining and nested LOOCV on the shared export and model state.
- Compare schema 9 with a two-feature intercept-plus-flow model and the reported-flow ridge.
- Record the outcome here and in [automatic-extraction.md](automatic-extraction.md).
- If the feature schema or model class changes again, add an ADR and bump the schema version. A
  schema bump resets incompatible stored models while preserving old records; stored-model
  compatibility must be explicit.

## References

- Vahidi et al., recursive least squares with forgetting (Clemson PDF).
- Mohseni et al., "Variable-rate forgetting", ACC 2022.
- Gregory Gundersen, Bayesian linear regression (McGill lecture).
- PyMC multilevel modeling primer.
- Rasmussen and Williams, *Gaussian Processes for Machine Learning*.
- scikit-learn `HuberRegressor` documentation.
- Romano et al., conformalized quantile regression.
- Adams and MacKay, Bayesian online changepoint detection.
- Schmieder et al., 2023; Cameron et al., *Matter* 2020, espresso extraction kinetics.
- Yates et al., 2023, small-sample cross-validation.
