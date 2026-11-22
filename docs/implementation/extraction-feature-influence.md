# Extraction feature contribution audit

Analysis date: 2026-11-15. Two completed release-app records were exported read-only. Original device records and exported hashes are unchanged. User-identified motion around 33.75 seconds is excluded from sensor conclusions and occurs after both frozen decisions; it is not used as evidence of a scale fault.

> Historical note: this audit describes schema 7. Schema 9 (2026-11-18) keeps thirteen of these
> coordinates, including control-flow trend, control-flow/mean ratio and measured temperature, and
> removes latency, availability flags and near-constant diagnostics from the model while keeping
> them in records. See [ADR 0003](../adr/0003-restore-trajectory-schema-nine.md).

## Feature removal and scope

Schema 7 removes old indices 13 (stop RTT) and 19 (stop RTT availability), leaving 30 features. Initial models, live prediction, incremental learning, history-model loading and full rebuilding use this layout. Diagnostic stop RTT is still recorded after the stop response. Existing schema-6 models project coefficients and covariance onto retained coordinates, and rebuilding projects frozen historical features without editing records. See [ADR 0001](../adr/0001-causal-extraction-feature-schema.md).

This audit calls the actual compiled Rust C ABI against temporary local model catalogs: it verifies schema-7 initialization, historical-model migration and two-shot rebuilding, then cross-checks the rebuilt coefficients/covariance with independent NumPy arithmetic to 1e-12. No app deployment, device model update or live extraction was performed.

## What influence means here

For a linear model, each term contributes `coefficient[i] × normalizedFeature[i]` grams to the unclamped residual prediction. These contributions are relative to a zero-coordinate baseline, not causal effects, SHAP values, or evidence that removing a feature improves accuracy. Neither historical decision activates the 0–15 g output clamp.

The two historical predictions used different frozen models: Shot 1 used the old 1.6-second prior with no learned shots; Shot 2 used a rebuilt one-shot model. Comparing their contribution magnitudes does not isolate the effect of feature values from model changes.

| Historical decision | Predicted additional weight | Observed additional weight | Recent-flow contribution | Other contributions combined |
|---|---:|---:|---:|---:|
| Shot 1 | 5.039 g | 10.000 g | 5.039 g | 0.000 g |
| Shot 2 | 8.829 g | 9.800 g | 7.822 g | 1.007 g |

Recent flow accounts for 88.6% of the signed residual prediction in Shot 2. All other terms together add 1.007 g; the largest individual non-flow term is status-query RTT, about 0.081 g. This does not establish an independent latency effect: query latency barely varies across these two shots.

## All retained features

Indices below are schema 7; the legacy column identifies the previous 32-coordinate layout. Values are normalized inputs. Historical contribution is from the model actually frozen for Shot 2. The final column describes the common model rebuilt from both shots using current settings and is **in-sample**.

| Index | Legacy | Feature | Shot 1 input | Shot 2 input | Historical Shot 2 contribution, g | After-two-shot mean absolute contribution, g |
|---:|---:|---|---:|---:|---:|---:|
| 0 | 0 | Intercept | 1.00000 | 1.00000 | +0.06812 | 0.09046 |
| 1 | 1 | Recent flow | 1.04973 | 0.95215 | +7.82201 | 8.35185 |
| 2 | 2 | Flow trend | 0.34422 | -0.13343 | -0.00313 | 0.00490 |
| 3 | 3 | Mean flow | 0.99941 | 0.97327 | +0.06626 | 0.08638 |
| 4 | 4 | Flow variation | 0.20961 | 0.22773 | +0.00325 | 0.00457 |
| 5 | 5 | Outflow duration | 0.37578 | 0.33335 | +0.00853 | 0.01043 |
| 6 | 6 | Yield | 0.84500 | 0.73000 | +0.04202 | 0.05040 |
| 7 | 7 | Outflow known | 1.00000 | 1.00000 | +0.06812 | 0.09046 |
| 8 | 8 | Early mean flow | 0.92377 | 0.91134 | +0.05735 | 0.07544 |
| 9 | 9 | Recent/mean ratio | 0.05035 | -0.02170 | -0.00007 | 0.00012 |
| 10 | 10 | Dose | 1.05556 | 1.05556 | +0.07590 | 0.10079 |
| 11 | 11 | Yield/dose ratio | 0.88947 | 0.76842 | +0.04656 | 0.05584 |
| 12 | 12 | Start RTT | 0.07425 | 0.06657 | +0.00034 | 0.00041 |
| 13 | 14 | Status RTT | 1.09105 | 1.09037 | +0.08104 | 0.10757 |
| 14 | 15 | Scale-query RTT | 0.19505 | 0.19693 | +0.00262 | 0.00350 |
| 15 | 16 | Scale interval | 0.09491 | 0.10003 | +0.00065 | 0.00089 |
| 16 | 17 | Scale jitter | 0.03365 | 0.00149 | +0.00000 | 0.00001 |
| 17 | 18 | Receive age | 0.00060 | 0.00023 | +0.00000 | 0.00000 |
| 18 | 20 | Scale-query RTT known | 1.00000 | 1.00000 | +0.06812 | 0.09046 |
| 19 | 21 | Pre-infusion available | 1.00000 | 1.00000 | +0.06812 | 0.09046 |
| 20 | 22 | Pre-infusion enabled | 0.00000 | 0.00000 | +0.00000 | 0.00000 |
| 21 | 23 | Pre-infusion time | 0.00000 | 0.00000 | +0.00000 | 0.00000 |
| 22 | 24 | Pre-infusion wait | 0.00000 | 0.00000 | +0.00000 | 0.00000 |
| 23 | 25 | Target temperature | 0.92000 | 0.92000 | +0.05766 | 0.07656 |
| 24 | 26 | Measured temperature | 0.92000 | 0.92000 | +0.05766 | 0.07656 |
| 25 | 27 | Pressure setting | 0.70000 | 0.70000 | +0.03338 | 0.04432 |
| 26 | 28 | Temperature age | 0.02616 | 0.02810 | +0.00005 | 0.00007 |
| 27 | 29 | Target temperature known | 1.00000 | 1.00000 | +0.06812 | 0.09046 |
| 28 | 30 | Measured temperature known | 1.00000 | 1.00000 | +0.06812 | 0.09046 |
| 29 | 31 | Pressure setting known | 1.00000 | 1.00000 | +0.06812 | 0.09046 |

## Identifiability and limitations

- 14 of the 30 coordinates are constant across these two frozen decisions. With two labels, the design matrix rank is 2; after centering, there is only 1 varying direction. A 30-feature independent-effect estimate is not identifiable.
- Intercept, outflow-known, query-available, pre-infusion-available, and all three context-available flags are all 1. Their individual attribution is driven by priors and normalization, not independent observations.
- Dose, pressure and both temperatures are unchanged. Pre-infusion is disabled in both shots. These records cannot establish their causal effects, or establish that their features are unnecessary.
- Current flow, average flow, early flow, duration, yield and brew ratio are related. Individual coefficients can redistribute their combined contribution; ranking them as independent causes would be misleading.
- A coefficient of zero or a small contribution does not prove no effect; it can mean no exposure, no independent variation, or strong prior shrinkage.

## Current-settings replay

Using current priors/settings and training on Shot 1 only predicts 8.829 g additional weight at Shot 2's frozen decision, versus 9.800 g observed. This is one chronological held-out frozen-decision check; it is not a closed-loop alternative-stop trial.

After fitting both shots, predictions at those same frozen decisions are 10.088 g and 9.265 g against labels 10.000 g and 9.800 g. Those are training-set fits, not evidence of third-shot accuracy. No third shot exists in the exported data.

The evidence supports keeping recent flow as the baseline and comparing reduced models after more shots. It does not justify deleting the remaining small terms solely on the basis of this audit.

Private raw exports, complete CSV/JSON metrics, analysis script and chart remain under ignored `analysis/common/exports/release-scale-review-20261115/`. Reproduce `feature_influence.py` with the host Rust library built and NumPy/Matplotlib installed.
