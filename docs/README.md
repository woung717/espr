# Documentation

## Current implementation

- [Equipment management and controls](implementation/equipment.md): supported equipment, settings, presets, schedules, telemetry, timers, and recovery.
- [Registration and connection](implementation/registration-auto-detection.md): identity, initialization, pairing/MTU, independent connections, and reconnect policy; includes protocol evidence used in firmware research.
- [Machine operations and recovery](implementation/machine-operation-recovery.md): work-mode encoding, status confirmation, temperature readback, and command pacing.
- [Automatic extraction](implementation/automatic-extraction.md): native ownership, prediction, settling, history, learning, and model lifecycle.
- [Local data and maintenance](implementation/local-data.md): storage, additive transfers, corrections, rebuilding, and temporary recording isolation.
- [Schema-7 decision](adr/0001-causal-extraction-feature-schema.md): unavailable stop-response features and compatible migration.
- [Seeded initial model](adr/0004-seed-initial-model-from-release-catalog.md): release learned-catalog initial coefficients, covariance, and learned-shot count for schema 9.

## Extraction conditioning and canonical flow

- [Unified weight conditioning and canonical flow (ADR 0005)](adr/0005-unified-weight-conditioning-and-canonical-flow.md): accepted decisions for one DOT-equivalent flow definition, adaptive weight conditioning, schema-10 migration, and validation.
- [Three-second settling and extended seed (ADR 0006)](adr/0006-three-second-settling-and-extended-seed.md): 3 s zero-flow completion window and simulated 3 s labels for existing seed records.
- [Extraction flow conditioning and canonical flow (design)](implementation/extraction-flow-conditioning.md): implementation-level data model, conditioner, flow rules, migration, and test plan for schema 10.

## Product plans and research

- [Product specification](specs/mobile-app.md) and [design](specs/mobile-app-design.md) retain requirements and discussion for unfinished capabilities.
- [Model evaluation plan](implementation/extraction-model-evaluation.md) and [feature contribution audit](implementation/extraction-feature-influence.md) retain deferred experiments, assumptions, and limits.
- The ignored local `analysis/` tree retains reverse-engineering evidence, firmware research, source snapshots, design discussions, and research inputs (including retained physical extraction records under `analysis/common/research/extraction-records/`). These are separate from disposable debug/deployment exports. Original inputs are versioned in `bins/`.

Runtime setup and checks are in the [root README](../README.md), [mobile README](../apps/mobile/README.md), and the two driver READMEs. Agent conventions are in [AGENTS.md](../AGENTS.md).
