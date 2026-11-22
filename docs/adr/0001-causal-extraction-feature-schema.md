# Remove unavailable stop-response features without discarding learned extraction models

Status: superseded by [ADR 0003](0003-restore-trajectory-schema-nine.md) through
[ADR 0002](0002-ten-feature-schema-eight.md). This record describes the schema-6 to schema-7
transition and remains as historical rationale.

Schema 7 removes schema-6 indices 13 (stop-command RTT) and 19 (its availability flag), because the response cannot be known at the stop decision; RTT remains diagnostic telemetry. Rather than resetting valid learned models, loading projects coefficients and both covariance axes onto the retained 30 coordinates, preserves learned counts, and projects frozen historical features during full rebuilds without rewriting records. Initial models, live prediction and incremental learning use the same coordinates; this preserves existing decision predictions when the removed features are zero, as in the inspected records, while malformed and unknown schemas still fall back to the prior.
