# HappyGo and Black Mirror Integrated Mobile App Design

Date: 2026-11-11

Status: Requirements interview complete. The follow-up to-spec request produced the [issue specification](MOBILE_APP_SPEC.md), published as [GitHub #1](https://github.com/woung717/espr/issues/1). The published specification is the implementation reference. App implementation has not started.

## 1. Product and Scope

Register, manage, and use HappyGo machines and TIMEMORE Black Mirror scales in one iOS and Android app built with React Native and [Ignite](https://github.com/infinitered/ignite).

The initial Bluetooth registration/display request expanded during the interview to include:

- All equipment features exposed by the original HappyGo app, except OTA.
- Scale measurements, tare, timer controls, automatic brewing modes, and model-specific settings.
- BLE reception, extraction-state processing, and stop handling while switching apps or locking the screen.
- Local registration/settings, automatic connection/reconnection, Korean and English, and light/dark themes.

Excluded: machine/scale OTA; login, accounts, and cloud synchronization; recreation of vendor community/content/support services; target-weight or predictive machine stopping; iOS notification actions; and uninterrupted control guarantees after force quit, OS force stop, or phone reboot. Scale automatic modes are distinct from target-weight machine stopping.

## 2. Target Devices and Original-App Behavior

| Category | Implementation targets |
| --- | --- |
| Machine | M14, PCM03, PCM03S, PCM03SPRO, PCM03SMAX |
| Scale | OLD_DOUBLE/TES08, DOT/TES017, BASIC3/TES016, ESPRO/TES015 |

Cover all nine models as far as the APK analysis and existing drivers allow. Do not restrict implementation to one available hardware pair. Record implementation coverage separately from physical-device validation.

Reproduce original labels, units, conversions, ranges, visibility rules, and controls. Do not blanket-disable features because they were reconstructed through static analysis. Respect unsupported model capabilities and original-app exposure of low-level commands.

Do not invent physical units for pressure or timing fields. Resolve unclear presentation rules through further original-code analysis. Distinguish M14 heating from PCM extraction, and derive extended PCM settings and limits from device responses rather than model names alone.

## 3. Screens

| Condition or screen | Behavior |
| --- | --- |
| No registered devices | Device registration page |
| At least one registered device | Extraction, temperature, and weight home screen |
| Only a machine or scale registered | Usable home; registration guidance for the missing category |
| Device management | Machine/scale groups, active selection, add, and unregister |
| Machine features | Model-specific temperature, operation, settings, appointments, presets, history, and information |
| Scale features | Model-specific measurements, tare, timer, automatic modes, and settings |

Allow manual extraction without a scale. Save multiple devices with at most one active machine and one active scale. Use Ignite and this structure for layout; copying both original apps' full screen layouts is not required.

## 4. Registration and Persistence

Registration succeeds only after device selection, actual connection, model verification, and successful local persistence. App registration and OS pairing are separate states.

- Coordinate one scan and classify advertisements using machine/scale rules; the shared FFF0 service UUID is insufficient.
- When advertisements are ambiguous, combine manual model selection with connected-device information verification.
- Reject mismatched or insufficiently identified devices without saving; provide an explanation and retry.
- Prevent duplicate registrations and preserve platform device IDs, including on iOS.
- Implement actual OS pairing/bond readiness for modern scales before reporting successful registration.
- Persist registered devices and active selections locally across app restarts.
- Unregister by disconnecting that device and removing its app record; retain OS pairing and device settings.

## 5. Machine Features

| Area | Original model-specific functionality |
| --- | --- |
| Status | Current temperature, battery/charging, operating state, and errors |
| Temperature | Read/change target, Celsius/Fahrenheit, and temperature presets |
| Operation | M14 heating start/stop; PCM heated extraction, hot water, extraction-only, and start/stop |
| PCM settings | Pressure selection, soaking, standstill, extraction settings, and device-provided ranges |
| Appointments | Mode, time, alarm/silent behavior, sound selection, and enabled state |
| Clock | Device time synchronization |
| History | Today's counts, daily history, original period charts, XLSX export, and supported history deletion |
| Maintenance | Device/hardware/firmware information and supported settings resets |

Deletion and reset require explicit user actions. BLE write completion alone does not establish an actual state change; use protocol responses and observed state.

## 6. Scale Features

- Original model-supported weight, flow, timer, battery, and related information.
- Tare and timer start/pause/reset.
- Supported standard, pour-over, and espresso automatic modes, including stage transitions and presentation.
- ESPRO source-mode restoration and saturation-state handling.
- Original model-specific name, unit, precision, sound, standby, sensitivity, powder weight, ratio, brightness, and other exposed settings.
- Legacy dual-sensor selection and measurements matching original behavior. Distinguish device-reported and app-derived data.

Pausing a scale timer does not stop the machine. Scale automatic modes do not imply target-weight machine stopping.

## 7. Connection, Extraction, and Background Policies

- Automatically connect the last selected machine and scale on launch and foreground return.
- Start extraction or change temperature only through user actions; do not replay those commands after reconnection.
- Reconnect automatically after disconnection. Gate normal controls on fresh state and distinguish stale measurements from current readings.
- Block active-device changes and unregistering during extraction until machine stop is confirmed.
- If stop cannot be confirmed, offer recovery and direct-device-check guidance. Sending a stop does not establish completion.
- Continue reception, extraction-state processing, and stop handling during app switching and screen lock. Background entry itself does not stop the machine.
- Show Android connection/extraction status and a stop action in an ongoing notification. Use the same native stop path as the home screen.
- Respect OS permissions, settings, and execution conditions. Continuous control after force termination is outside the guarantee.

## 8. Architecture

| Layer | Responsibility |
| --- | --- |
| React Native and Ignite | Screens, navigation, themes, input, and state presentation |
| Android Kotlin | BLE, pairing, reception, extraction state, stop handling, connectedDevice foreground service, and notification |
| iOS Swift | CoreBluetooth, pairing, reception, extraction state, stop handling, background events, and restoration |
| Existing TypeScript packages | Protocol, command, response, and validation-vector references for native implementations |

Each device has one connection/queue owner. Existing ble-plx and new native paths must not independently own the same device. Stop transmission must not wait for JavaScript execution or rendering.

Retain the existing integration design's single-scan and independent-device-session principles, with native execution ownership for background requirements. A Rust prediction core is not mandatory for this scope.

## 9. Language and Theme

- Support Korean and English. Follow device language settings by default and allow an in-app override.
- Support Ignite light/dark themes. Follow device appearance settings by default.

## 10. Completion Criteria

- Verify model-specific functionality and protocol implementation for all nine models.
- Use available physical iOS and Android devices to verify registration/pairing, simultaneous machine/scale connections, and model-specific controls.
- Verify reception, state processing, and stopping during screen lock and app switching, including Android notification stops.
- Verify state refresh after disconnection/reconnection and absence of replayed operating commands.
- Verify persisted registrations, unregistering, duplicate prevention, language, and themes.
- Record actual model/firmware/OS combinations; do not mark unavailable hardware as physically validated.

Existing drivers have fake-transport and type-level validation. Native builds, real pairing, physical behavior, and simultaneous connections remain unverified; writing this document does not complete those checks.

## 11. Sources and Decision Record

- [HappyGo UI analysis](../../happygo/docs/04-ui.md) and [HappyGo driver](../../../packages/happygo-ble/README.md)
- [Black Mirror app analysis](../../blackmirror/docs/02-app-architecture-and-ui.md) and [Black Mirror driver](../../../packages/blackmirror-ble/README.md)
- [Existing integration design](HAPPYGO_TIMEMORE_INTEGRATION.md) and [predictive stop design](PREDICTIVE_EXTRACTION_CONTROL_DESIGN.md)
- [Android background BLE](https://developer.android.com/develop/connectivity/bluetooth/ble/background)
- [Apple background processing](https://developer.apple.com/library/archive/documentation/NetworkingInternetWeb/Conceptual/CoreBluetooth_concepts/CoreBluetoothBackgroundProcessingForIOSApps/PerformingTasksWhileYourAppIsInTheBackground.html)
- [Apple BLE restoration/relaunch rules](https://developer.apple.com/documentation/technotes/tn3115-bluetooth-state-restoration-app-relaunch-rules)

This record incorporates Q1–Q27. User answers superseded initial recommendations for Q4 home routing, Q12 background operation, Q18 full machine functionality, Q19 scale automatic modes/timers, Q22 OTA exclusion, and Q24 original-app presentation.

The follow-up to-spec request and test-seam confirmation are complete. Follow the published specification and project agent configuration during implementation.
