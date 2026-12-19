# Three-second settling and extended seed labels

Status: accepted and implemented. This supersedes the 2.5-second settling rule in
[ADR 0005](0005-unified-weight-conditioning-and-canonical-flow.md) and regenerates the embedded
schema-10 initial seed.

## Context

The 2.5-second stable-zero-flow completion window could finalize a shot while intermittent slow
drips were still continuing. Increasing the window to 3 seconds reduces premature completion, but
the existing eligible target records were recorded and finalized at the old 2.5-second boundary.
All 33 eligible archived records therefore have only about 2.5-2.6 seconds of terminal stable
zero-flow data, not the 3 seconds needed for labels under the new rule. Records with at least
3 seconds of recorded terminal zero-flow data are used unchanged if present; the current eligible
set has none.

## Decision

1. The completion rule requires canonical flow exactly zero and conditioned-weight stability below
   `0.05 g` continuously for `3000 ms`. Missing samples do not advance it, and nonzero flow or a
   weight change of at least `0.05 g` resets it. The completion event is `zeroFlowHeld3000ms`.
2. Existing records are extended to the new boundary:
   - If a record already contains at least 3 seconds of terminal stable zero-flow data, its stored
     final weight is used as-is.
   - Otherwise its terminal zero-flow trajectory is extended to 3 seconds using a fixed-seed
     simulation fitted to the observed existing late-tail settling distribution. Stable-zero
     intervals starting in the final 15% of the post-stop tail give an exponential drip hazard
     `lambda = 0.3324 /s`; drip weight increments are sampled from the observed late-tail
     increments (`0.1 g` and `0.2 g`). A drip resets the zero-flow window and repeats until a
     3-second stable zero window is reached. Each shot's label is the average of 200,000 simulated
     extensions; the 33-shot RLS seed update uses the existing neutral prior and schema-10
     features, with `learnedShots=33`.
   - The simulated label payload is SHA-256
     `496028eb9a5621df9821a27025ab67bdd98d3e040ce3bdf572ac7a257dda0c2e`; eligible IDs and
     archived record payload hashes remain those recorded in `math.rs`.
3. The UI settling text states 3 seconds, and regression tests check the 2900/3000 ms boundary and
   the new event name.

## Consequences

- Shots require an extra 0.5 seconds of unchanged zero flow before completion, reducing premature
  finalization when drips are intermittent.
- The default schema-10 seed coefficients change slightly (intercept `5.75123`, recent-flow
  coefficient `8.24121`), reflecting the expected small residual weight gain during the extra
  settling time; covariance is unchanged because it depends on the fixed decision features.
- Stored historical records are not rewritten. Live learning after the change uses the 3-second
  completion label directly.
