# espr Mobile

Generated from Ignite 11.5.0 and adapted for T01–T05 and T07–T12: equipment registration/management, PCM controls/settings, and legacy dual-sensor scale controls.

## Run

From the repository root, run `npm run bootstrap`. Then run `npm run ios` or `npm run android` here with the corresponding native SDK installed. These commands generate the native app and link the local Expo module. Use physical equipment for BLE validation; simulator or mock tests cannot establish equipment compatibility.

### Side-by-side development build

The generated Android project does not include a second package by default. After `expo prebuild`, run `npm run android:variant` and build with Gradle property overrides:

```sh
npm run android:variant
cd android
./gradlew :app:assembleRelease
./gradlew :app:assembleDebug -PappIdSuffix=_dev -PappName=Espr_dev
```

The first build updates `com.espr.mobile`; the second installs `com.espr.mobile_dev` as `Espr_dev` without replacing production data. Re-run `npm run android:variant` after regenerating the native project.

An empty registration list opens registration. Search nearby equipment and connect. The driver detects the model from the device response; there is no model picker. The app saves a device only after native readiness, actual driver model/initialization checks, and successful local persistence. The home screen displays registered equipment and current readings. One machine and one scale can remain connected independently.

Language defaults to the device language, with Korean/English/system choices. Appearance defaults to system, with light/dark/system choices. Preferences and registrations use local MMKV storage.

## Transport ownership

The app directly imports the local `@espr/happygo-ble` and `@espr/blackmirror-ble` packages. Their protocol implementations and command queues are reused rather than ported.

The Expo transport provides scanning, profile-directed GATT opening, raw writes/notifications, standard characteristic reads, and closing. TES08 uses the driver package’s legacy GATT profile and standard 180A information reads without bonding. Kotlin owns Android bond creation, real bond-state observation, rejection, and timeout. Swift uses a read-only model probe encoded by the existing scale package to allow protected GATT writes to complete system pairing before driver initialization; iOS does not expose Android-style bond creation or enumeration. Native connection callbacks must complete before the driver's connection/initialization proceeds. Actual protected characteristics and pairing behavior still need equipment validation.

Each native connection has a token to reject old-connection events in the app. Device-specific failures close only that transport. Removing the TS bonding hook does not remove the native readiness requirement.

PCM controls use explicit user actions. Start/stop require a fresh status read after the command. Unconfirmed operations retain a persisted equipment-change lock; reconnect the same machine and read its state, or stop it again after checking it directly. This is recovery guidance, not proof that a disconnected machine stopped. Registered devices reconnect on launch, foreground return and Bluetooth availability. Link loss schedules up to three reconnect attempts with 2/4/8-second delays. Only the last selected machine and scale connect; start/temperature/extraction-settings/appointment mutations are not replayed. PCM initialization synchronizes its clock before requesting live status, matching the original app. Background execution and notification stop remain later tickets.

Machine settings expose device-provided temperature and extraction bounds, Celsius/Fahrenheit, local named presets, appointments (mode, time, sound, silent/alarm, enable), and clock synchronization. Appointment saves synchronize the local clock first and read the settings back. TES08 supports explicit sensor selection, tare, and timer commands. Its timer display is labeled as app-derived; legacy commands have transport completion only, since this protocol has no command acknowledgement.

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

Integration tests use the real driver packages with a fake native transport at the public equipment-session seam. They verify model identity, native readiness ordering, initialization, persistence failure, independent connections, units, and late-data suppression. Screen tests verify registration routing, selection, errors, simultaneous readings, and machine controls. Session tests additionally cover equipment switching/removal, preset persistence, range validation/readback, operation safety/restart recovery, scheduling, and TES08 sensor/timer behavior.

`typecheck:swift` checks the OS adapter against CoreBluetooth on macOS; it is not an iOS app build. Android adapter source can be checked with Kotlin and an Android API JAR; the full app requires the Android SDK and Gradle. Expo exports validate JS/Hermes bundles, while prebuild validates native project generation. None of these replace hardware pairing tests.

Before claiming physical compatibility, verify each available model/firmware/OS combination: permission denial/retry, discovery and model confirmation, pairing acceptance/cancellation, simultaneous machine/scale readings, disconnect isolation, and persisted registration after restart. Record unavailable devices as not tested.

## Provenance

The app scaffold, reusable components, fonts, and theme system come from [Ignite](https://github.com/infinitered/ignite). Starter account, demo, and content screens were removed from the application source. App-specific protocol behavior comes from the repository's driver packages.
