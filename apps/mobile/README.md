# espr Mobile

Generated from Ignite 11.5.0 and adapted for T01–T05: PCM registration/status and modern Black Mirror registration/pairing/weight display.

## Run

From the repository root, run `npm run bootstrap`. Then run `npm run ios` or `npm run android` here with the corresponding native SDK installed. These commands generate the native app and link the local Expo module. Use physical equipment for BLE validation; simulator or mock tests cannot establish equipment compatibility.

An empty registration list opens registration. Search nearby equipment, confirm the printed model, and connect. The app saves a device only after native readiness, actual driver model/initialization checks, and successful local persistence. The home screen displays registered equipment and current readings. One machine and one scale can remain connected independently.

Language defaults to the device language, with Korean/English/system choices. Appearance defaults to system, with light/dark/system choices. Preferences and registrations use local MMKV storage.

## Transport ownership

The app directly imports the local `@espr/happygo-ble` and `@espr/blackmirror-ble` packages. Their protocol implementations and command queues are reused rather than ported.

The Expo transport provides scanning, opening, raw writes/notifications, and closing. Kotlin owns Android bond creation, real bond-state observation, rejection, and timeout. Swift uses a read-only model probe encoded by the existing scale package to allow protected GATT writes to complete system pairing before driver initialization; iOS does not expose Android-style bond creation or enumeration. Native connection callbacks must complete before the driver's connection/initialization proceeds. Actual protected characteristics and pairing behavior still need equipment validation.

Each native connection has a token to reject old-connection events in the app. Device-specific failures close only that transport. Removing the TS bonding hook does not remove the native readiness requirement.

Background extraction and notification stop are later tickets. The current registration slice does not claim background extraction guarantees or expose extraction controls.

## Lint and format

```sh
npm run compile
npm run lint:ts
npm run lint:kotlin
npm run lint:swift
npm run lint
npm run format
npm run format:check
```

- TypeScript: Ignite ESLint rules plus Prettier, configured locally.
- Kotlin: ktlint 1.8.0 with Android Studio style and four-space indentation.
- Swift: SwiftFormat 0.64.6 with Swift 5.9 rules and four-space indentation; `--lint` performs read-only checks.
- Native tools are downloaded on demand into an ignored cache, pinned by version and SHA-256. Java must be available through `JAVA_HOME` or `PATH`. The current pinned SwiftFormat download supports macOS.
- Existing driver packages keep their own Biome configuration and checks.

## Tests and build checks

```sh
npm test -- --runInBand
npm run typecheck:swift
npx expo-modules-autolinking resolve --platform apple
npx expo-modules-autolinking resolve --platform android
npx expo prebuild --no-install
npx expo export --platform android --platform ios --output-dir .expo/export-check
```

Integration tests use the real driver packages with a fake native transport at the public equipment-session seam. They verify model identity, native readiness ordering, initialization, persistence failure, independent connections, units, and late-data suppression. Screen tests verify registration routing, selection, errors, and simultaneous readings.

`typecheck:swift` checks the OS adapter against CoreBluetooth on macOS; it is not an iOS app build. Android adapter source can be checked with Kotlin and an Android API JAR; the full app requires the Android SDK and Gradle. Expo exports validate JS/Hermes bundles, while prebuild validates native project generation. None of these replace hardware pairing tests.

Before claiming physical compatibility, verify each available model/firmware/OS combination: permission denial/retry, discovery and model confirmation, pairing acceptance/cancellation, simultaneous machine/scale readings, disconnect isolation, and persisted registration after restart. Record unavailable devices as not tested.

## Provenance

The app scaffold, reusable components, fonts, and theme system come from [Ignite](https://github.com/infinitered/ignite). Starter account, demo, and content screens were removed from the application source. App-specific protocol behavior comes from the repository's driver packages.
