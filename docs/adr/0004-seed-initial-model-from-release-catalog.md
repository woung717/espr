# Seed the initial extraction model from the release learned catalog

Status: accepted. This supersedes the fixed `10.3 g` initial-prior values in
[ADR 0003](0003-restore-trajectory-schema-nine.md) for the default model; the schema-9 coordinates,
RLS hyperparameters, and learning rules are unchanged.

## Context

Fresh installs, missing model keys, and malformed or incompatible stored models previously started
from the hand-built schema-9 prior: intercept `10.3 g`, zero recent-flow coefficient, and diagonal
variances `1.0`, `4.0`, and `0.2`. The release app's active on-device catalog contains a learned
schema-9 model trained from 33 eligible shots. The product requested that this already learned stop
model be used as the app's initial values.

## Decision

`Model::default()` now returns the release catalog's exact schema-9 coefficients, 13×13 covariance
matrix, and `learnedShots=33`. `Model::load` still validates schema version, vector lengths,
finite/bounded values, positive diagonal entries, and covariance symmetry; incompatible or corrupt
stored models reset to this seeded default. Fresh installs, catalogs without a matching key, and
explicit retraining start from this default. Compatible stored catalogs remain authoritative and
are not rewritten.

The RLS observation-noise regularization (`0.1`), forgetting factor (`0.99`), innovation clamp
(`±8 g`), residual clamp (`0–15 g`), covariance normalization limit (`10`), feature coordinates,
prediction formula, learning eligibility, and history projection rules are unchanged.

## Consequences

- A fresh app install starts with the release model's stop-prediction behavior and a learned-shot
  count of 33; each subsequent verified training shot increments that count.
- Existing compatible catalogs on upgraded apps continue to load unchanged.
- Explicit model rebuilding replays retained records from the seeded default baseline instead of
  the former hand-built prior.
- The Rust numerical parity fixture now checks the seeded coefficients/covariance and the next RLS
  update against independent arithmetic for the new default.
