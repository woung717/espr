# HappyGo and Black Mirror Integrated React Native Mobile App

Status: ready-for-agent

## Problem Statement

Managing a HappyGo machine and a TIMEMORE Black Mirror scale in separate apps splits device registration, extraction controls, temperature settings, and weight monitoring. The user wants one mobile app that retains the original apps' equipment features and continues receiving data, tracking extraction, and processing stops while another app is open or the screen is locked.

## Solution

Build an iOS and Android app with React Native and Ignite. Show device registration when no devices are saved; otherwise show a home screen for extraction, temperature, and weight. Group equipment into machines and scales, save multiple devices, and allow one active machine and one active scale simultaneously.

Provide the original HappyGo machine features except OTA, together with model-specific scale measurements, tare, timer controls, automatic modes, and settings. Native sessions own connections, device state, and stop processing; the UI displays their state. Persist registration, selection, and settings locally without accounts. Support Korean and English and light and dark themes.

## User Stories

1. As a mobile user, I want to use one iOS or Android app for my HappyGo machine and Black Mirror scale, so that I can manage my coffee equipment in one place.
2. As a new user, I want to see device registration when no devices are saved, so that I know how to get started.
3. As a registered user, I want to open an extraction, temperature and weight home screen, so that I can immediately use my equipment.
4. As a user with only one device type, I want to use the home screen and see registration guidance for the missing type, so that I can start without owning both devices.
5. As a machine owner, I want to start manual extraction without a scale, so that a missing scale does not block machine use.
6. As an equipment owner, I want to see machines and scales grouped separately, so that I can distinguish their roles.
7. As an equipment owner, I want to discover supported nearby devices in one scan, so that I can register either type without switching apps.
8. As an equipment owner, I want to select a model when advertisements are ambiguous, so that I can connect equipment that cannot be identified from its name alone.
9. As an equipment owner, I want to have the selected model checked against device information before saving, so that incorrect or unconfirmed registrations are rejected.
10. As a scale owner, I want to complete required operating-system pairing, so that my scale is ready before registration succeeds.
11. As an equipment owner, I want to receive actionable discovery, permission, pairing and registration errors with retry, so that I can recover from setup failures.
12. As an equipment owner, I want to avoid duplicate registrations, so that my saved list stays accurate.
13. As an equipment owner, I want to retain registered devices and selections after closing the app, so that I do not repeat setup each time.
14. As an equipment owner, I want to save multiple devices and select one active machine and one active scale, so that I can switch between my equipment.
15. As an equipment owner, I want to automatically connect the last selected devices on launch and foreground return, so that my usual setup is ready with minimal effort.
16. As an equipment owner, I want to remove a registration without erasing device settings or operating-system pairing, so that I can manage this app independently.
17. As an equipment owner, I want to recover connections without replaying extraction or temperature commands, so that reconnection does not unexpectedly operate my machine.
18. As an equipment owner, I want to distinguish old measurements from fresh readings while disconnected, so that I do not mistake stale data for current conditions.
19. As an equipment owner, I want to wait for fresh device state before normal controls become available, so that my actions use the current session state.
20. As a machine owner, I want to see supported temperature, battery, charging, operating and error information, so that I understand my machine status.
21. As a machine owner, I want to read and change target temperature within model-specific limits, so that I can configure the machine correctly.
22. As a machine owner, I want to use Celsius or Fahrenheit as in the original app, so that temperature values are familiar.
23. As a machine owner, I want to manage temperature presets, so that I can reuse preferred settings.
24. As a PCM owner, I want to select supported heated extraction, hot-water and extraction-only modes, so that I can use the operating modes available in the original app.
25. As a PCM owner, I want to start and stop the selected operation, so that I can control extraction directly.
26. As a PCM owner, I want to configure pressure selection, soaking, standstill and supported extraction settings, so that I retain the original app machine capabilities.
27. As a machine owner, I want to see original labels, units, conversions and selectable ranges, so that the replacement app behaves consistently with the original.
28. As a machine owner, I want to configure supported appointments including mode, time, alarm or silent behavior and enabled state, so that I retain device scheduling functionality.
29. As a machine owner, I want to synchronize the device clock, so that device schedules use the intended time.
30. As a machine owner, I want to view current-day counts and historical daily counts, so that I can review machine usage.
31. As a machine owner, I want to view supported history periods and charts and export XLSX, so that I can analyze and share machine usage.
32. As a machine owner, I want to explicitly clear supported history or reset supported settings, so that maintenance actions happen only when I request them.
33. As a machine owner, I want to view model, hardware and firmware information, so that I can identify my equipment and software version.
34. As a scale owner, I want to see model-supported weight, flow, timer and battery readings, so that I can follow brewing measurements.
35. As a legacy dual-scale owner, I want to select the appropriate measurement sensor using original-app behavior, so that the displayed weight corresponds to the intended load.
36. As a scale owner, I want to tare the scale, so that I can exclude the cup weight.
37. As a scale owner, I want to start, pause and reset the scale timer, so that I can control brew timing.
38. As a scale owner, I want to use model-supported standard, pour-over and espresso modes with their stage transitions, so that I retain the scale automatic brewing workflows.
39. As an ESPRO owner, I want to have the source mode restored after leaving the relevant workflow, so that the scale does not remain in an unintended mode.
40. As an ESPRO owner, I want to use supported saturation-state behavior, so that the app follows the scale brewing process.
41. As a scale owner, I want to use model-supported name, unit, precision, sound, standby and sensitivity settings, so that I can configure normal scale behavior.
42. As a scale owner, I want to use supported powder-weight, ratio and brightness settings, so that I retain model-specific scale controls.
43. As a brewing user, I want to continue receiving device data and processing extraction state while switching apps or locking the screen, so that brewing does not depend on the home screen remaining visible.
44. As a brewing user, I want to keep native stop processing available while the app is backgrounded, so that the stop path does not wait for a JavaScript render.
45. As an Android user, I want to see connection and extraction status in an ongoing notification, so that I can follow the active session outside the app.
46. As an Android user, I want to stop extraction from the ongoing notification, so that I do not need to reopen the app to stop the machine.
47. As a brewing user, I want to have home and notification stop actions use the same session, so that stop behavior remains consistent.
48. As a brewing user, I want to wait for confirmed machine stop before changing active equipment or removing it, so that an active extraction is not abandoned by device management.
49. As a brewing user, I want to see recovery and direct-device-check guidance when stop cannot be confirmed, so that an uncertain result is not shown as completed.
50. As a Korean or English user, I want to start with my device language and optionally change the app language, so that the app uses language I understand.
51. As a mobile user, I want to use light or dark appearance with the device setting as default, so that the app fits my display preferences.
52. As an equipment owner, I want to use local equipment features without an account or cloud synchronization, so that ordinary operation is independent of vendor account services.
53. As an equipment owner, I want to have all eight analyzed models considered for implementation and actual validation recorded separately, so that implementation coverage is not confused with hardware-tested compatibility.

## Implementation Decisions

- Target iOS and Android with React Native and Ignite. Pin specific versions after validating native build compatibility.
- Target machine models PCM03, PCM03S, PCM03SPRO, PCM03SMAX, and the observed PCM03SMAXP project, and scale models OLD_DOUBLE/TES08, DOT/TES017, BASIC3/TES016, and ESPRO/TES015.
- Build device management, integrated home, model-specific machine and scale features, local persistence, native device sessions, and platform background execution modules. The UI and Android notification use the same public session commands and state events.
- Kotlin and Swift own OS BLE connections, notification readiness, and pairing/bond lifecycle. The existing driver packages own device command queues, initialization, framing, and response/measurement parsing through an injected native transport. Each device has one GATT owner. A Rust prediction core is not required.
- Use the existing driver packages directly for machine and scale communication; do not duplicate their protocol implementations in the app. Background extraction tickets must preserve the specified native stop guarantees while retaining the drivers as the protocol authority.
- Coordinate a single scan while keeping per-device connections, subscriptions, decoding, queues, and session generations independent. A shared service UUID alone cannot identify a product.
- Complete registration only after user selection, actual connection, model verification, and successful local persistence. Never ask the user to choose a model. Use advertisement information to choose a protocol family, then detect and verify the actual model through connected-device information. Do not save mismatched, insufficiently identified, or unsuccessfully paired devices.
- Implement OS pairing and bond readiness entirely in the host native layer. Remove bonding hooks and timers from the TypeScript driver packages. Native transport opening must wait for Android bond and GATT readiness; iOS uses CoreBluetooth protected-GATT/system-pairing behavior.
- Persist platform device IDs, device category, verified model, display information, and active selection. Do not assume MAC addresses are universal identifiers. Persisted connection state does not establish a new connection's actual state.
- Prevent duplicate registrations. Unregistering disconnects that device and removes its local registration while preserving OS pairing and device settings.
- Show the home screen when at least one device is registered. Allow either category to operate independently, show registration guidance for a missing category, and permit manual machine extraction without a scale.
- Connect the last selected machine and scale on launch and foreground return. Reconnect after disconnection without replaying extraction or temperature changes. Gate normal controls on fresh state and distinguish stale measurements from current readings.
- Reproduce original-app labels, units, conversions, selectable ranges, feature visibility, and controls. Do not blanket-disable features solely because they were reconstructed through static analysis. Resolve uncertain units or UI rules through further source analysis rather than inventing physical units.
- Detect PCM temperature limits and extended extraction settings from device responses rather than model names alone.
- Machine features include temperature, units, presets, model-specific operating modes and start/stop, PCM pressure selections and soaking/standstill/extraction settings, appointments, clock synchronization, daily counts, history, period charts, XLSX export, history deletion, device/hardware/firmware information, and supported settings resets. Destructive operations require an explicit user action.
- Scale features include model-supported weight, flow, time, battery, tare, timer controls, standard/pour-over/espresso automatic modes and stage transitions, ESPRO source-mode restoration and saturation behavior, and all device settings exposed by the original app. Do not expose unsupported low-level commands as universal controls.
- Reproduce legacy dual-scale sensor selection and measurement presentation. Distinguish device-reported values from app-derived values. Pausing the scale timer does not stop the machine.
- Distinguish BLE write completion, protocol response, observed state changes, and extraction completion. Send machine stops using the starting mode and do not show completion without stop confirmation.
- Block active-device switching and unregistering during extraction until machine stop is confirmed. If confirmation is unavailable, provide recovery and direct-device-check guidance.
- Continue operation during app switching and screen locking; entering the background is not a stop trigger. Configure iOS CoreBluetooth background events and restoration and an Android connectedDevice foreground service. Distinguish supported background execution from user force termination.
- Provide an Android ongoing notification with connection/extraction status and a stop action using the same native stop path as the home screen. Handle OS notification permissions and settings.
- Support Korean and English, defaulting to the device language settings with an in-app override. Support light and dark themes, also following device settings by default.

## Testing Decisions

- The user-approved primary integration seam is the application equipment session's public commands and state events, backed by the existing drivers and native BLE transport. Verify UI and notification requests through this shared seam rather than adding separate state-machine seams per screen.
- Good tests verify externally visible state, transmitted effects, and persistence outcomes for user actions and device responses. Avoid mirroring implementation structure or asserting private call sequences.
- Reuse existing HappyGo and Black Mirror fake-transport tests, frame encoding vectors, split/corrupted input and checksum/CRC cases, model initialization and controls, timeout/disconnection cases, and late-callback tests. These vectors come from analysis, not captured real-device sessions.
- Exercise the real driver packages against their existing vectors; the app native layer does not reimplement protocols. Use per-device fake transports, lifecycle events, and persistence substitutes at the integrated session seam to test registration success/failure, duplicates, partial connectivity, independent connections, reconnection, and state refresh.
- Verify model-specific commands, supported capabilities, and response-derived ranges, including extended PCM settings, legacy sensors, modern scale units and pairing, and ESPRO mode restoration.
- Verify that home and notification stop requests produce the same session outcome and that write success alone does not mark completion. Cover active-device change/deletion restrictions and unconfirmed-stop states.
- Verify that reconnecting or returning to the foreground does not replay start or settings commands, and that old-session callbacks or stale measurements do not contaminate the new session.
- At app level, cover registration/home routing, single-category setups, persisted registrations and unregistering, model-specific feature visibility, original units/ranges/presentation, language/theme behavior, presets, history, and XLSX export.
- Automated tests do not prove OS background behavior. Use available physical iOS and Android devices to verify pairing, simultaneous connections, original equipment controls, screen-lock/app-switch data reception and stop processing, Android notification stops, and reconnection.
- Completion requires implementation verification across all eight models and a record of the model, firmware, and OS combinations actually tested. Do not describe unavailable hardware as physically validated.

## Out of Scope

- Machine or scale OTA downloads, updates, and recovery.
- Login, accounts, cloud synchronization, and reproduction of the original apps' community, content, or support services.
- Target-weight machine stopping, residual-drip prediction, and learning models. The scales' own automatic brewing modes remain in scope.
- Mandatory adoption of a Rust prediction core.
- Actions from iOS notifications.
- Guarantees of uninterrupted control after user force quit, OS force stop, or phone reboot.
- Multiple simultaneously active machines or multiple simultaneously active scales.

## Further Notes

- This spec synthesizes interview answers Q1–Q27, the test-seam confirmation, and subsequent instructions to exclude the unsupported device family, use the existing driver packages directly, and move bonding entirely into native transport. The user's expanded final scope takes precedence over the initial registration-only scope.
- Existing BLE drivers are implemented but validated using fake transports and type checking. Native builds, actual pairing, simultaneous connections, and model-specific physical behavior remain validation work for this implementation.
- Original UI findings come from static analysis, not a complete verified live-screen specification. Resolve uncertain presentation, units, and mode mappings through additional original-app analysis and hardware comparison.
- iOS restoration does not imply unlimited execution or continuous control through process death. Android services also have OS execution and notification constraints. Record results by platform and model.
- Publishing this spec does not implement the app, build it, or complete hardware validation.
