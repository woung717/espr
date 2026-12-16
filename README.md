# espr

An iOS and Android coffee-equipment app built from Ignite 11.5.0, with local HappyGo PCM, TIMEMORE Black Mirror, BOOKOO Themis and Felicita scale driver packages.

## Current delivery

T01–T05 and T07–T12 provide registration, saved-equipment management, legacy dual-sensor scale controls, PCM temperature/presets, confirmed start/stop, extraction settings, appointments, and clock synchronization. One machine and one scale can be connected simultaneously. Registered devices connect automatically on launch, foreground return and Bluetooth availability, with bounded reconnect attempts. Background execution remains a later delivery in the [specification](docs/specs/mobile-app.md), published as [GitHub #1](https://github.com/woung717/espr/issues/1). See the [equipment reference](docs/implementation/equipment.md) for current behavior and validation boundaries, and the [documentation index](docs/README.md) for extraction, storage, plans, and research.

| Category | Current app models |
| --- | --- |
| Machine | PCM03, PCM03S, PCM03SPRO, PCM03SMAX, PCM03SMAXP |
| Scale | OLD_DOUBLE/TES08, DOT/TES017, BASIC3/TES016, ESPRO/TES015, BOOKOO_THEMIS_ULTRA, BOOKOO_THEMIS_MINI, FELICITA_ARC, FELICITA_PARALLEL, FELICITA_INCLINE |

BOOKOO Themis and Felicita scales use the local `@espr/bookoo-ble` and `@espr/felicita-ble` driver packages for registration, automatic connection, manual controls, and automatic extraction. Felicita advertisements and frames do not identify Arc/Parallel/Incline, so Felicita registration asks the user to select the model before connecting; the other scale families keep automatic model detection. Real-device compatibility, including the BOOKOO/Felicita driver README checklists, must be recorded separately from implementation coverage.

## Setup

Use Node 22 and npm. The native app requires Xcode for iOS, or a JDK and Android SDK for Android.

```sh
npm run bootstrap
npm run typecheck
npm test
cd apps/mobile
npm run ios
# Or: npm run android
```

Bootstrap installs locked dependencies, builds the local driver packages, and installs the app. Native code is maintained as a local Expo module and generated through Expo prebuild. Use a development build; Expo Go cannot load the custom BLE transport. Generated platform projects, dependency folders, and build products are ignored.

For Python helper work, use one root environment:

```sh
python3 -m venv .venv
.venv/bin/python --version
```

## Code checks

```sh
npm run typecheck
npm test
npm run lint
npm run format
```

The app uses ESLint/Prettier for TypeScript, ktlint 1.8.0 for Kotlin, and SwiftFormat 0.64.6 for Swift. Native formatter downloads are version-pinned and SHA-256 checked. Kotlin checks need Java; the bundled SwiftFormat artifact currently requires macOS. Individual commands and verification details are in the [mobile README](apps/mobile/README.md).

## Architecture

- `apps/drivers/`: device command encoding, response parsing, initialization, units, and queues.
- `apps/native/`: shared Rust extraction control, prediction, and learning.
- `apps/mobile/`: Ignite UI, registration/persistence, and driver-backed equipment sessions.
- The local Expo module owns OS BLE/GATT connections and bond readiness. It transports bytes without duplicating device protocols.
- [Agent configuration](AGENTS.md) defines repository language and tracker conventions.

Historical reverse-engineering artifacts remain local in the ignored analysis directory. Original APK/XAPK and firmware inputs are versioned in `bins/`. Tool environments, caches, and `.venv` are also excluded from commits.
