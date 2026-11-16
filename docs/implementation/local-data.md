# Local data and maintenance

This reference preserves the storage and transfer behavior established during completed local migrations. Application code and regression tests remain authoritative; one-off device scripts and duplicate migration backups are not retained.

## Storage

Android registrations, presets, preferences, and legacy extraction entries use `files/mmkv/mmkv.default` with its companion `.crc` file. Treat the pair as one storage snapshot. Use the bundled MMKV implementation to change values; do not hand-edit the binary format or replace its data without matching metadata. Registered devices use `espr.registeredDevices.v1`; legacy history uses the `espr.extraction.*.v1` keys.

Native records live under `files/extraction-rust-v1` on Android and `Library/Application Support/extraction-rust-v1` on iOS. Each record filename is the SHA-256 of its shot ID. The active model catalog is `models/state.json`; it is independent of historical embedded model snapshots. See [record and model lifecycle](automatic-extraction.md#record-and-model-lifecycle).

App settings are distinct from Expo development-launcher state and framework caches. Android package-specific preferences have package-specific filenames. Moving user settings between `com.espr.mobile` and `com.espr.mobile_dev` does not require moving developer server history or replacing framework preferences.

## Access and transfer

Android `run-as` works for debuggable development installs, not a non-debuggable release package. A matching-signature temporary instrumentation package can export app-private data through its target context without launching application logic. Remove that instrumentation and staging payloads after use.

Before maintenance, stop writers and snapshot both source and destination user data. Compare live destination hashes against that snapshot before writing and read back every changed file afterward. Keep source data unchanged unless the requested operation explicitly changes it.

An additive transfer identifies duplicate extractions by shot ID, devices by device ID, presets by preset ID, and storage values by key. Existing destination entries take precedence. Merge legacy history indexes consistently with any added records. Do not overwrite an existing model catalog simply because a source catalog has a newer timestamp; model import or rebuilding is a separate operation. Preserve original BLE evidence and correction/manual-save provenance.

## Corrections and model rebuilding

History corrections are offline maintenance, not a live sensor filter. Retain source evidence and label the correction method. Recalculate completion endpoints under the current accepted-sample/settling policy rather than relabeling arbitrary late samples. Native history readers should validate the resulting records.

Deleting a history entry, changing retraining inclusion, and rebuilding models are distinct operations. An inclusion preference affects the next explicit rebuild and must not immediately change an active model. Use the native history service for preference writes and rebuilding; copied historical `trainedModel` values are not the authoritative catalog. See [automatic extraction](automatic-extraction.md) for eligibility and schema migration.

## Temporary recording sessions

A filming session can use an isolated in-memory equipment session and copies of history records. Simulated telemetry, edited replay tails, presets, and shortened phases must not write to real history or train real models. Restore source files, the original installed APK, user data, device settings, and temporary instrumentation/network controls after filming. The final delivered video can be retained without its scripts, fixtures, captures, or duplicate backups.
