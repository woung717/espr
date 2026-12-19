import {
  AppState,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  type AppStateStatus,
} from "react-native"
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake"
import { MaterialCommunityIcons } from "@expo/vector-icons"
import { act, fireEvent, render, waitFor } from "@testing-library/react-native"
import { SafeAreaInsetsContext } from "react-native-safe-area-context"

import { EquipmentSession, type SavedDevice } from "@/services/devices/EquipmentSession"
import type { DeviceSession, SessionSnapshot } from "@/services/devices/types"
import { doseStorageKey } from "@/services/extraction/dose"
import { exampleExtraction } from "@/services/extraction/exampleExtraction"
import type { ExtractionSummary } from "@/services/extraction/types"
import { ACTIVE_WORK_KEEP_AWAKE_TAG } from "@/services/keepAwake"
import { colors } from "@/theme/colors"
import { ThemeProvider } from "@/theme/context"
import { storage } from "@/utils/storage"

import { NativePeer } from "../../../test/nativePeer"
import { AppShell } from "../AppShell"
import { shouldRefreshMachine } from "./equipment/ControlParts"

jest.mock("@/services/devices/types", () => ({
  MACHINE_MODELS: ["PCM03", "PCM03S", "PCM03SPRO", "PCM03SMAX"],
  SCALE_MODELS: [
    "DOT",
    "BASIC3",
    "ESPRO",
    "BOOKOO_THEMIS_ULTRA",
    "BOOKOO_THEMIS_MINI",
    "FELICITA_ARC",
    "FELICITA_PARALLEL",
    "FELICITA_INCLINE",
  ],
}))
jest.mock("../../services/devices/deviceSession", () => ({ deviceSession: null }))

jest.mock("@expo/vector-icons", () => ({
  Feather: () => null,
  MaterialCommunityIcons: jest.fn(() => null),
}))

beforeEach(() => {
  AppState.currentState = "active"
  jest.spyOn(AppState, "addEventListener").mockReturnValue({ remove: jest.fn() })
  jest.mocked(activateKeepAwakeAsync).mockClear()
  jest.mocked(deactivateKeepAwake).mockClear()
})

afterEach(() => {
  storage.delete(doseStorageKey)
})

function nativeSession(initial?: Partial<SessionSnapshot>) {
  let listener: ((state: SessionSnapshot) => void) | undefined
  const state: SessionSnapshot = {
    devMode: false,
    scanning: false,
    bluetoothState: "poweredOn",
    candidates: [],
    devices: [],
    ...initial,
  }
  const session: DeviceSession = {
    setExtractionLearningInclusion: jest.fn(async () => exampleExtraction()),
    saveFailedExtractionRecord: jest.fn(async () => {}),
    deleteExtractionRecord: jest.fn(async () => {}),
    retrainExtractionModels: jest.fn(async () => ({
      trainedShots: 0,
      modelCount: 0,
      excludedShots: 0,
    })),
    startAutomaticExtraction: jest.fn(async () => {}),
    selectAutomaticExtractionPreset: jest.fn(async (id, presetId) => {
      state.devices = state.devices.map((device) => {
        if (device.id !== id) return device
        const preset = device.presets?.find((item) => item.id === presetId)
        if (!preset) return device
        return {
          ...device,
          automaticExtractionProfile: {
            presetId: preset.id,
            name: preset.name,
            wire: preset.wire,
            unit: preset.unit,
            parameters: { ...preset.parameters },
          },
        }
      })
      listener?.({ ...state })
    }),
    ensureAutomaticExtractionProfile: jest.fn(async (id) => {
      state.devices = state.devices.map((device) => {
        if (
          device.id !== id ||
          device.automaticExtractionProfile ||
          device.lastKnown?.automaticExtractionProfile ||
          !device.temperatureSettings ||
          !device.workParameters
        )
          return device
        const work = device.workParameters
        return {
          ...device,
          automaticExtractionProfile: {
            wire: device.temperatureSettings.presetWire,
            unit: device.temperatureUnit ?? "celsius",
            parameters: {
              pressure: work.pressure.value,
              soaking: work.soaking.value,
              standstill: work.standstill.value,
              ...(work.extraction ? { extraction: work.extraction.value } : {}),
            },
          },
        }
      })
      listener?.({ ...state })
    }),
    setAutomaticExtractionProfile: jest.fn(async (id, profile) => {
      state.devices = state.devices.map((device) =>
        device.id === id ? { ...device, automaticExtractionProfile: profile } : device,
      )
      listener?.({ ...state })
    }),
    stopAutomaticExtraction: jest.fn(async () => {}),
    suspendAutomaticExtraction: jest.fn(async () => {}),
    getExtractionHistory: jest.fn(async () => []),
    getExtractionRecord: jest.fn(async () => undefined),
    resume: jest.fn(async () => {}),
    refreshBatteries: jest.fn(async () => {
      for (const device of state.devices)
        if (
          device.registered &&
          device.state === "ready" &&
          !device.commandPending &&
          device.model !== "OLD_DOUBLE"
        )
          await session.refreshBattery(device.id)
    }),
    reconnectSaved: jest.fn(async () => {}),
    getState: jest.fn(async () => state),
    scan: jest.fn(async () => {}),
    stopScan: jest.fn(async () => {}),
    setAppointment: jest.fn(async () => {}),
    syncClock: jest.fn(async () => {}),
    setWorkParameters: jest.fn(async (id, value) => {
      state.devices = state.devices.map((device) => {
        if (device.id !== id || !device.workParameters) return device
        const work = device.workParameters
        return {
          ...device,
          workParameters: {
            ...work,
            pressure: { ...work.pressure, value: value.pressure },
            soaking: { ...work.soaking, value: value.soaking },
            standstill: { ...work.standstill, value: value.standstill },
            ...(work.extraction && value.extraction != null
              ? { extraction: { ...work.extraction, value: value.extraction } }
              : {}),
          },
        }
      })
      listener?.({ ...state })
    }),
    refreshSettings: jest.fn(async () => {}),
    startOperation: jest.fn(async () => {}),
    stopOperation: jest.fn(async () => {}),
    refreshMachine: jest.fn(async () => {}),
    refreshBattery: jest.fn(async () => {}),
    setTemperature: jest.fn(async (id, value, unit) => {
      state.devices = state.devices.map((device) =>
        device.id === id && device.temperatureSettings
          ? {
              ...device,
              temperatureSettings: {
                ...device.temperatureSettings,
                presetWire: Math.round(unit === "celsius" ? value * 1.8 + 32 : value),
              },
            }
          : device,
      )
      listener?.({ ...state })
    }),
    startPreheat: jest.fn(async () => {}),
    setTemperatureUnit: jest.fn(async () => {}),
    savePreset: jest.fn(async () => {}),
    applyPreset: jest.fn(async (id, presetId) => {
      state.devices = state.devices.map((device) => {
        if (device.id !== id) return device
        const preset = device.presets?.find((item) => item.id === presetId)
        if (!preset) return device
        return {
          ...device,
          temperatureUnit: preset.unit,
          temperatureSettings: device.temperatureSettings
            ? { ...device.temperatureSettings, presetWire: preset.wire }
            : null,
          workParameters: device.workParameters
            ? {
                ...device.workParameters,
                pressure: { ...device.workParameters.pressure, value: preset.parameters.pressure },
                soaking: { ...device.workParameters.soaking, value: preset.parameters.soaking },
                standstill: {
                  ...device.workParameters.standstill,
                  value: preset.parameters.standstill,
                },
                ...(device.workParameters.extraction
                  ? {
                      extraction: {
                        ...device.workParameters.extraction,
                        value: preset.parameters.extraction!,
                      },
                    }
                  : {}),
              }
            : null,
        }
      })
      listener?.({ ...state })
    }),
    removePreset: jest.fn(async () => {}),
    selectDevice: jest.fn(async () => {}),
    disconnectDevice: jest.fn(async () => {}),
    unregister: jest.fn(async () => {}),
    selectSensor: jest.fn(async () => {}),
    setScaleTimerMode: jest.fn(async () => {}),
    scaleAction: jest.fn(async () => {}),
    register: jest.fn(async () => {}),
    addListener: jest.fn((callback) => {
      listener = callback
      return { remove: jest.fn() }
    }),
  }
  return {
    session,
    emit: (next: Partial<SessionSnapshot>) => {
      act(() => {
        Object.assign(state, next)
        listener?.({ ...state })
      })
    },
  }
}
function show(session: DeviceSession | null) {
  return render(
    <SafeAreaInsetsContext.Provider value={{ top: 44, bottom: 34, left: 0, right: 0 }}>
      <ThemeProvider>
        <AppShell session={session} />
      </ThemeProvider>
    </SafeAreaInsetsContext.Provider>,
  )
}
async function loaded(bridge: ReturnType<typeof nativeSession>) {
  await waitFor(() => expect(bridge.session.getState).toHaveBeenCalled())
  await act(async () => {})
}

test("the equipment screen renders a device registered by a real session", async () => {
  const native = new NativePeer()
  let saved: SavedDevice[] = []
  const session = new EquipmentSession(native, {
    load: () => saved,
    save: (records) => {
      saved = records
    },
  })
  try {
    native.discover("machine", "machine")
    await session.register("machine", "PCM03SMAX")
    const view = show(session)
    await waitFor(() => expect(view.getByText("Espresso machine · PCM03SMAX")).toBeTruthy())
    expect(view.getByText("Connected")).toBeTruthy()
    view.unmount()
  } finally {
    await session.dispose()
  }
})

test("an empty registration screen searches through the native session", async () => {
  const bridge = nativeSession()
  const view = show(bridge.session)
  await waitFor(() => expect(bridge.session.getState).toHaveBeenCalled())
  expect(view.getByTestId("page-title").props.children).toBe("Equipment")
  expect(view.queryByText("Your coffee, connected.")).toBeNull()
  expect(view.queryByText("Find nearby devices")).toBeNull()
  fireEvent.press(view.getByText("Add Espresso Machine"))
  await act(async () => {})
  await waitFor(() => expect(bridge.session.scan).toHaveBeenCalledTimes(1))
})

test("each tab page uses its tab name as the page title", async () => {
  const bridge = nativeSession()
  const view = show(bridge.session)
  await loaded(bridge)
  expect(view.getByTestId("page-title").props.children).toBe("Equipment")
  fireEvent.press(view.getByRole("tab", { name: "Automatic extraction" }))
  expect(view.getByTestId("page-title").props.children).toBe("Automatic extraction")
})

test("registration asks the session to detect the model instead of presenting a model picker", async () => {
  const bridge = nativeSession({
    candidates: [{ id: "machine", name: "Hi-t-1", rssi: -42, models: ["PCM03", "PCM03SMAX"] }],
  })
  const view = show(bridge.session)
  await act(async () => {})
  expect(view.queryByText("Hi-t-1")).toBeNull()
  fireEvent.press(view.getByText("Add Espresso Machine"))
  await act(async () => {})
  await view.findByText("Hi-t-1")
  expect(view.queryByLabelText("PCM03SMAX")).toBeNull()
  fireEvent.press(view.getByText("Connect and register"))
  await waitFor(() => expect(bridge.session.selectDevice).toHaveBeenCalledWith("machine"))
  expect(view.queryByLabelText("Device menu: Espresso machine")).toBeNull()
  bridge.emit({
    devices: [
      {
        id: "machine",
        name: "Hi-t-1",
        model: "PCM03SMAX",
        category: "machine",
        registered: true,
        state: "ready",
        temperature: 60,
        battery: 50,
      },
    ],
  })
  expect(view.getByLabelText("Device menu: Espresso machine")).toBeTruthy()
  expect(view.getByText("60 °C")).toBeTruthy()
})

test("Felicita registration requires choosing Arc, Parallel, or Incline before connecting", async () => {
  const bridge = nativeSession({
    candidates: [
      {
        id: "felicita",
        name: "FELICITA",
        rssi: -42,
        models: ["FELICITA_ARC", "FELICITA_PARALLEL", "FELICITA_INCLINE"],
      },
    ],
  })
  const view = show(bridge.session)
  await loaded(bridge)
  fireEvent.press(view.getByText("Add Scale"))
  await act(async () => {})
  await view.findByText("FELICITA")
  expect(view.getByText("Select the Felicita model")).toBeTruthy()
  expect(
    view.getByRole("button", { name: "Connect and register" }).props.accessibilityState.disabled,
  ).toBe(true)
  const option = view.getByRole("radio", { name: "Felicita Parallel" })
  expect(option.props.accessibilityState.checked).toBe(false)
  fireEvent.press(option)
  expect(
    view.getByRole("radio", { name: "Felicita Parallel" }).props.accessibilityState.checked,
  ).toBe(true)
  expect(
    view.getByRole("button", { name: "Connect and register" }).props.accessibilityState.disabled,
  ).toBe(false)
  fireEvent.press(view.getByText("Connect and register"))
  await waitFor(() =>
    expect(bridge.session.selectDevice).toHaveBeenCalledWith("felicita", "FELICITA_PARALLEL"),
  )
})

test("a mismatched model stays on registration and reports the session error", async () => {
  const bridge = nativeSession()
  const view = show(bridge.session)
  await waitFor(() => expect(bridge.session.getState).toHaveBeenCalled())
  bridge.emit({
    error: "modelMismatch",
    devices: [
      {
        id: "wrong",
        name: "Scale",
        model: "DOT",
        category: "scale",
        registered: false,
        state: "failed",
      },
    ],
  })
  expect(view.getByTestId("page-title").props.children).toBe("Equipment")
  expect(view.getByText(/model could not be verified/)).toBeTruthy()
})

test("machine and scale readings remain visible together and disconnection clears live measurements", async () => {
  const machine = {
    id: "machine",
    name: "Machine",
    model: "PCM03" as const,
    category: "machine" as const,
    registered: true,
    state: "ready" as const,
    temperature: 60,
  }
  const scale = {
    id: "scale",
    name: "Scale",
    model: "BASIC3" as const,
    category: "scale" as const,
    registered: true,
    state: "ready" as const,
    weightGrams: 36,
  }
  const bridge = nativeSession({ devices: [scale, machine] })
  const view = show(bridge.session)
  await view.findByText("36.0 g")
  expect(view.getByText("60 °C")).toBeTruthy()
  expect(
    view.getAllByText(/^(Espresso machine|Scale) · /).map((node) => node.props.children),
  ).toEqual(["Espresso machine · PCM03", "Scale · BASIC3"])
  bridge.emit({ devices: [machine, { ...scale, state: "disconnected", weightGrams: null }] })
  expect(view.queryByText("36.0 g")).toBeNull()
  expect(view.getByText("60 °C")).toBeTruthy()
})

test("web or a missing development module provides guidance instead of fake Bluetooth", () => {
  const view = show(null)
  expect(view.getByText(/development build to use Bluetooth/)).toBeTruthy()
})

test("the home controls start an operation and save a device-bounded temperature", async () => {
  const bridge = nativeSession({
    devices: [
      {
        id: "machine",
        name: "Machine",
        model: "PCM03SMAX",
        category: "machine",
        registered: true,
        state: "ready",
        operation: "idle",
        temperatureSettings: {
          kind: "temperatureSettings",
          minWire: 100,
          maxWire: 200,
          presetWire: 140,
          raw: new Uint8Array(),
        },
      },
    ],
  })
  const view = show(bridge.session)
  await loaded(bridge)
  for (const label of ["Start heated extraction", "Start hot water", "Start extraction"]) {
    expect(view.getByRole("button", { name: label })).toBeTruthy()
    expect(view.queryByText(label)).toBeNull()
  }
  for (const label of ["Heat+brew", "Heat", "Brew"]) expect(view.getByText(label)).toBeTruthy()
  fireEvent.press(view.getByRole("button", { name: "Start extraction" }))
  await waitFor(() =>
    expect(bridge.session.startOperation).toHaveBeenCalledWith("machine", "onlyExtraction"),
  )
  fireEvent.press(view.getByLabelText("Device menu: Espresso machine"))
  fireEvent.press(view.getByLabelText("Extraction settings"))
  fireEvent.press(view.getByLabelText("Target temperature 70"))
  expect(view.queryByText("Set temperature")).toBeNull()
  await waitFor(() =>
    expect(bridge.session.setTemperature).toHaveBeenCalledWith("machine", 70, "celsius"),
  )
  expect(await view.findByText("Settings saved · Target temperature: 70 °C")).toBeTruthy()
})

test("the preheat sheet starts a backed-up preheat at the chosen temperature", async () => {
  const bridge = nativeSession({
    devices: [
      {
        id: "machine",
        name: "Machine",
        model: "PCM03SMAX",
        category: "machine",
        registered: true,
        state: "ready",
        operation: "idle",
        temperatureSettings: {
          kind: "temperatureSettings",
          minWire: 100,
          maxWire: 204,
          presetWire: 197,
          raw: new Uint8Array(),
        },
      },
    ],
  })
  const view = show(bridge.session)
  await loaded(bridge)
  fireEvent.press(view.getByRole("button", { name: /^Preheat:/ }))
  expect(view.getByText("Preheat temperature")).toBeTruthy()
  expect(view.getByLabelText("Preheat temperature 96").props.accessibilityState).toMatchObject({
    selected: true,
  })
  expect(view.getByRole("switch", { name: "Include extraction" }).props.value).toBe(true)
  fireEvent(view.getByRole("switch", { name: "Include extraction" }), "valueChange", false)
  fireEvent.press(view.getByLabelText("Preheat temperature 96"))
  fireEvent.press(view.getByText("Start preheat"))
  await waitFor(() =>
    expect(bridge.session.startPreheat).toHaveBeenCalledWith("machine", 96, "celsius", false),
  )
  await waitFor(() => expect(view.queryByText("Start preheat")).toBeNull())
})

test("the preheat sheet reloads the last started temperature", async () => {
  const bridge = nativeSession({
    devices: [
      {
        id: "machine",
        name: "Machine",
        model: "PCM03SMAX",
        category: "machine",
        registered: true,
        state: "ready",
        operation: "idle",
        preheatTemperature: { value: 94, unit: "celsius" },
        preheatExtraction: false,
        temperatureSettings: {
          kind: "temperatureSettings",
          minWire: 100,
          maxWire: 204,
          presetWire: 197,
          raw: new Uint8Array(),
        },
      },
    ],
  })
  const view = show(bridge.session)
  await loaded(bridge)
  fireEvent.press(view.getByRole("button", { name: /^Preheat:/ }))
  expect(view.getByLabelText("Preheat temperature 94").props.accessibilityState).toMatchObject({
    selected: true,
  })
  expect(view.getByRole("switch", { name: "Include extraction" }).props.value).toBe(false)
})

test("the temperature picker rounds device bounds to a 96 C maximum", async () => {
  const bridge = nativeSession({
    devices: [
      {
        id: "machine",
        name: "Machine",
        model: "PCM03SMAX",
        category: "machine",
        registered: true,
        state: "ready",
        operation: "idle",
        temperatureSettings: {
          kind: "temperatureSettings",
          minWire: 100,
          maxWire: 204,
          presetWire: 197,
          raw: new Uint8Array(),
        },
      },
    ],
  })
  const view = show(bridge.session)
  await loaded(bridge)
  fireEvent.press(view.getByRole("button", { name: "Target temperature 92 °C" }))
  expect(view.queryByText("Synchronize clock")).toBeNull()
  expect(view.queryByLabelText("Load preset")).toBeNull()
  expect(view.queryByText("Save preset")).toBeNull()
  await view.findAllByText("92 °C")
  expect(view.getByRole("button", { name: "Target temperature 92 °C" })).toBeTruthy()
  for (let index = 0; index < 5; index++)
    fireEvent.press(view.getByLabelText("Increase Target temperature"))
  expect(await view.findAllByText("96 °C")).toBeTruthy()
  expect(view.queryByText("Set temperature")).toBeNull()
  await waitFor(() =>
    expect(bridge.session.setTemperature).toHaveBeenCalledWith("machine", 96, "celsius"),
  )
  expect(bridge.session.setTemperature).toHaveBeenLastCalledWith("machine", 96, "celsius")
  await waitFor(() =>
    expect(view.getByRole("button", { name: "Target temperature 96 °C" })).toBeTruthy(),
  )
})

test("temperature unit choices split the available row in half", async () => {
  const bridge = nativeSession({
    devices: [
      {
        id: "machine",
        name: "Machine",
        model: "PCM03SMAX",
        category: "machine",
        registered: true,
        state: "ready",
        operation: "idle",
        temperatureSettings: {
          kind: "temperatureSettings",
          minWire: 100,
          maxWire: 200,
          presetWire: 140,
          raw: new Uint8Array(),
        },
      },
    ],
  })
  const view = show(bridge.session)
  await loaded(bridge)
  fireEvent.press(view.getByLabelText("Device menu: Espresso machine"))
  fireEvent.press(view.getByLabelText("Extraction settings"))
  const celsius = view.getByRole("radio", { name: "°C" })
  const fahrenheit = view.getByRole("radio", { name: "°F" })
  for (const choice of [celsius, fahrenheit]) {
    expect(StyleSheet.flatten(choice.props.style)).toMatchObject({ flex: 1, alignItems: "center" })
  }
  expect(StyleSheet.flatten(view.getByText("°C").props.style)).toMatchObject({
    color: colors.tint,
    fontFamily: "dmSansBold",
  })
  expect(StyleSheet.flatten(view.getByText("°F").props.style).color).toBe(colors.text)
})

test("machine polling only runs when pushed status is stale and the machine is idle", () => {
  const machine = {
    id: "machine",
    name: "Machine",
    model: "PCM03SMAX" as const,
    category: "machine" as const,
    registered: true,
    state: "ready" as const,
    receivedAtMs: 1000,
  }
  expect(shouldRefreshMachine(machine, 5000)).toBe(false)
  expect(shouldRefreshMachine(machine, 6000)).toBe(true)
  expect(shouldRefreshMachine({ ...machine, receivedAtMs: null }, 6000)).toBe(true)
  expect(shouldRefreshMachine({ ...machine, commandPending: true }, 6000)).toBe(false)
  expect(shouldRefreshMachine({ ...machine, operation: "running" }, 6000)).toBe(false)
})

test("extraction settings use sliders and extraction schedules live in a separate sheet", async () => {
  const appointment = {
    mode: "hotExtraction" as const,
    hour: 7,
    minute: 30,
    tip: "alarm" as const,
    beepIndex: 0,
    enabled: true,
  }
  const bridge = nativeSession({
    devices: [
      {
        id: "machine",
        name: "Machine",
        model: "PCM03SMAX",
        category: "machine",
        registered: true,
        state: "ready",
        operation: "idle",
        appointment,
        workParameters: {
          kind: "workParameters",
          pressure: { min: 0, max: 2, value: 0 },
          soaking: { min: 0, max: 10, value: 2 },
          standstill: { min: 0, max: 10, value: 3 },
          extraction: { min: 0, max: 60, value: 20 },
          extended: true,
          raw: new Uint8Array(),
        },
      },
    ],
  })
  const view = show(bridge.session)
  await loaded(bridge)
  fireEvent.press(view.getByLabelText("Device menu: Espresso machine"))
  fireEvent.press(view.getByLabelText("Extraction settings"))
  expect(view.queryByText("Save extraction schedule")).toBeNull()
  expect(view.queryByText("Synchronize clock")).toBeNull()
  fireEvent(view.getByLabelText("Extraction pressure"), "accessibilityAction", {
    nativeEvent: { actionName: "increment" },
  })
  expect(view.queryByText("Save extraction settings")).toBeNull()
  await waitFor(() =>
    expect(bridge.session.setWorkParameters).toHaveBeenCalledWith("machine", {
      pressure: 1,
      soaking: 2,
      standstill: 3,
      extraction: 20,
    }),
  )
  fireEvent.press(view.getByTestId("sheet-scrim"))
  fireEvent.press(view.getByLabelText("Device menu: Espresso machine"))
  fireEvent.press(view.getByLabelText("Extraction schedule"))
  expect(view.getByText("Save extraction schedule")).toBeTruthy()
  for (const label of ["Extraction mode", "Scheduled time", "Notification mode", "Alarm sound"]) {
    expect(view.getByText(label)).toBeTruthy()
  }
  const scheduleSwitch = view.getByRole("switch", { name: "Enable schedule" })
  expect(scheduleSwitch.props.value).toBe(true)
  expect(view.queryByRole("radio", { name: "Enabled" })).toBeNull()
  expect(view.queryByRole("radio", { name: "Disabled" })).toBeNull()
  fireEvent(scheduleSwitch, "valueChange", false)
  expect(view.getByRole("switch", { name: "Enable schedule" }).props.value).toBe(false)
  const dependentControls = [
    "Heated extraction",
    "Hot water",
    "Extraction",
    "Silent",
    "Alarm",
    "Ding dong",
    "Di di",
    "Bu gu",
    "Bi bi",
  ]
  for (const name of dependentControls) {
    expect(view.getByRole("radio", { name }).props.accessibilityState.disabled).toBe(true)
  }
  for (const name of ["Hour", "Minute"]) {
    const wheel = view.getByRole("adjustable", { name })
    const before = wheel.props.accessibilityValue.now
    expect(wheel.props.accessibilityState.disabled).toBe(true)
    fireEvent(wheel, "accessibilityAction", { nativeEvent: { actionName: "increment" } })
    expect(view.getByRole("adjustable", { name }).props.accessibilityValue.now).toBe(before)
  }
  expect(view.getByRole("switch", { name: "Enable schedule" }).props.disabled).toBe(false)
  expect(
    view.getByRole("button", { name: "Save extraction schedule" }).props.accessibilityState
      .disabled,
  ).toBe(false)
  fireEvent(scheduleSwitch, "valueChange", true)
  for (const name of dependentControls) {
    expect(view.getByRole("radio", { name }).props.accessibilityState.disabled).toBe(false)
  }
  fireEvent(scheduleSwitch, "valueChange", false)

  for (const name of ["Heated extraction", "Hot water", "Extraction"]) {
    expect(StyleSheet.flatten(view.getByRole("radio", { name }).props.style)).toMatchObject({
      flex: 1,
      minWidth: 0,
    })
  }
  expect(
    StyleSheet.flatten(view.getByRole("radio", { name: "Heated extraction" }).props.style),
  ).toMatchObject({ backgroundColor: colors.tintInactive, borderColor: colors.tint })
  expect(
    StyleSheet.flatten(view.getByRole("radio", { name: "Hot water" }).props.style),
  ).toMatchObject({ backgroundColor: colors.heatBackground, borderColor: colors.transparent })
  expect(
    StyleSheet.flatten(view.getByRole("radio", { name: "Extraction" }).props.style),
  ).toMatchObject({ backgroundColor: colors.successBackground, borderColor: colors.transparent })
  fireEvent.press(view.getByLabelText("Synchronize clock"))
  await waitFor(() =>
    expect(bridge.session.syncClock).toHaveBeenCalledWith("machine", expect.any(Date)),
  )
  const synchronizedAt = jest.mocked(bridge.session.syncClock).mock.calls[0][1]!
  const message = `Clock synchronized · ${synchronizedAt.toLocaleString("en-US")}`
  await view.findByText(message)
  expect(view.getAllByText(message)).toHaveLength(1)
  await act(async () => {})
  expect(
    StyleSheet.flatten(view.getByRole("button", { name: "Save extraction schedule" }).props.style),
  ).toMatchObject({ backgroundColor: colors.tint })
  fireEvent.press(view.getByText("Save extraction schedule"))
  await waitFor(() =>
    expect(bridge.session.setAppointment).toHaveBeenCalledWith("machine", {
      ...appointment,
      enabled: false,
    }),
  )
})

test("a scale card tares and shows timer controls once the timer is active", async () => {
  const scale = {
    id: "scale",
    name: "Scale",
    model: "BASIC3" as const,
    category: "scale" as const,
    registered: true,
    state: "ready" as const,
    weightGrams: 0,
    timerSeconds: 0,
    timerMode: false,
  }
  const bridge = nativeSession({ devices: [scale] })
  const view = show(bridge.session)
  await view.findByText("0.0 g")
  expect(view.queryByText("0.0 s")).toBeNull()
  fireEvent.press(view.getByText("Tare"))
  await waitFor(() => expect(bridge.session.scaleAction).toHaveBeenCalledWith("scale", "tare"))
  fireEvent(view.getByLabelText("Timer mode"), "valueChange", true)
  await waitFor(() => expect(bridge.session.setScaleTimerMode).toHaveBeenCalledWith("scale", true))
  bridge.emit({
    devices: [{ ...scale, timerMode: true, timerRunning: true, timerSeconds: 0.4 }],
  })
  await view.findByText("0.4 s")
  fireEvent.press(view.getByText("Stop"))
  await waitFor(() =>
    expect(bridge.session.scaleAction).toHaveBeenCalledWith("scale", "pauseTimer"),
  )
  bridge.emit({
    devices: [
      {
        ...scale,
        timerMode: true,
        timerRunning: false,
        timerPaused: true,
        timerSeconds: 0.4,
      },
    ],
  })
  fireEvent.press(view.getByText("Resume"))
  await waitFor(() =>
    expect(bridge.session.scaleAction).toHaveBeenCalledWith("scale", "startTimer"),
  )
  bridge.emit({
    devices: [
      {
        ...scale,
        timerMode: true,
        timerRunning: true,
        timerPaused: false,
        timerSeconds: 0.6,
      },
    ],
  })
  await view.findByText("0.6 s")
  expect(view.queryByText("Reset")).toBeNull()
  fireEvent.press(view.getByRole("button", { name: "Stop and reset timer 0.6 s" }))
  await waitFor(() =>
    expect(bridge.session.scaleAction).toHaveBeenCalledWith("scale", "resetTimer"),
  )
  expect(jest.mocked(bridge.session.scaleAction).mock.calls.slice(-2)).toEqual([
    ["scale", "pauseTimer"],
    ["scale", "resetTimer"],
  ])
})

test("machine presets load from the device menu and settings only offer saving", async () => {
  const bridge = nativeSession({
    devices: [
      {
        id: "machine",
        name: "Machine",
        model: "PCM03SMAX",
        category: "machine",
        registered: true,
        state: "ready",
        operation: "idle",
        temperatureSettings: {
          kind: "temperatureSettings",
          minWire: 100,
          maxWire: 204,
          presetWire: 197,
          raw: new Uint8Array(),
        },
        workParameters: {
          kind: "workParameters",
          extended: true,
          raw: new Uint8Array(),
          pressure: { min: 1, max: 9, value: 5 },
          soaking: { min: 0, max: 10, value: 2 },
          standstill: { min: 0, max: 10, value: 3 },
          extraction: { min: 10, max: 90, value: 30 },
        },
        presets: [
          {
            id: "morning-preset",
            createdAt: "2026-11-15T00:00:00.000Z",
            name: "Morning",
            wire: 195,
            unit: "celsius",
            parameters: { pressure: 5, soaking: 2, standstill: 3, extraction: 30 },
          },
        ],
      },
    ],
  })
  const view = show(bridge.session)
  await loaded(bridge)
  expect(view.UNSAFE_getAllByType(ScrollView)[0].props.keyboardShouldPersistTaps).toBe("handled")
  fireEvent.press(view.getByLabelText("Device menu: Espresso machine"))
  fireEvent.press(view.getByLabelText("Load preset"))
  expect(view.queryByLabelText("Preset name")).toBeNull()
  expect(view.getByText("Morning")).toBeTruthy()
  expect(view.getByText("91 °C · Extraction pressure 5")).toBeTruthy()
  fireEvent.press(view.getByRole("button", { name: "Load preset: Morning" }))
  await waitFor(() =>
    expect(bridge.session.applyPreset).toHaveBeenCalledWith("machine", "morning-preset"),
  )
  await waitFor(() => expect(view.queryByText("Morning")).toBeNull())
  fireEvent.press(view.getByLabelText("Device menu: Espresso machine"))
  fireEvent.press(view.getByLabelText("Extraction settings"))
  expect(view.queryByLabelText("Load preset")).toBeNull()
  expect(view.queryByText("Morning")).toBeNull()
  fireEvent.press(view.getByText("Save preset"))
  expect(view.UNSAFE_getAllByType(Modal).filter((modal) => modal.props.visible)).toHaveLength(1)
  fireEvent.changeText(view.getByLabelText("Preset name"), " Evening ")
  fireEvent.press(view.getByText("Save"))
  await waitFor(() =>
    expect(bridge.session.savePreset).toHaveBeenCalledWith("machine", "Evening", 91, "celsius"),
  )
  await waitFor(() => expect(view.queryByLabelText("Preset name")).toBeNull())
  expect(view.UNSAFE_getAllByType(Modal).filter((modal) => modal.props.visible)).toHaveLength(1)
  fireEvent.press(view.getByText("Save preset"))
  fireEvent.press(view.getByText("Cancel"))
  expect(view.queryByLabelText("Preset name")).toBeNull()
  expect(bridge.session.savePreset).toHaveBeenCalledTimes(1)
})

test("automatic settings writes preserve edit order even after closing the sheet", async () => {
  const bridge = nativeSession({
    devices: [
      {
        id: "machine",
        name: "Machine",
        model: "PCM03SMAX",
        category: "machine",
        registered: true,
        state: "ready",
        operation: "idle",
        temperatureSettings: {
          kind: "temperatureSettings",
          minWire: 100,
          maxWire: 204,
          presetWire: 197,
          raw: new Uint8Array(),
        },
        workParameters: {
          kind: "workParameters",
          pressure: { min: 0, max: 2, value: 0 },
          soaking: { min: 0, max: 10, value: 2 },
          standstill: { min: 0, max: 10, value: 3 },
          extended: false,
          raw: new Uint8Array(),
        },
      },
    ],
  })
  let finish!: () => void
  jest.mocked(bridge.session.setTemperature).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      }),
  )
  const view = show(bridge.session)
  await loaded(bridge)
  fireEvent.press(view.getByLabelText("Device menu: Espresso machine"))
  fireEvent.press(view.getByLabelText("Extraction settings"))
  expect(bridge.session.setWorkParameters).not.toHaveBeenCalled()
  fireEvent.press(view.getByLabelText("Target temperature 93"))
  fireEvent.press(view.getByLabelText("Target temperature 94"))
  fireEvent(view.getByLabelText("Extraction pressure"), "accessibilityAction", {
    nativeEvent: { actionName: "increment" },
  })
  fireEvent(view.getByLabelText("Pre-infusion time"), "accessibilityAction", {
    nativeEvent: { actionName: "increment" },
  })
  fireEvent.press(view.getByTestId("sheet-scrim"))
  await waitFor(() =>
    expect(bridge.session.setTemperature).toHaveBeenCalledWith("machine", 93, "celsius"),
  )
  expect(bridge.session.setTemperature).toHaveBeenCalledTimes(1)
  expect(bridge.session.setWorkParameters).not.toHaveBeenCalled()
  await act(async () => {
    finish()
  })
  await waitFor(() =>
    expect(bridge.session.setWorkParameters).toHaveBeenCalledWith("machine", {
      pressure: 1,
      soaking: 3,
      standstill: 3,
    }),
  )
  expect(bridge.session.setTemperature).toHaveBeenNthCalledWith(2, "machine", 94, "celsius")
  expect(bridge.session.setWorkParameters).toHaveBeenNthCalledWith(1, "machine", {
    pressure: 1,
    soaking: 2,
    standstill: 3,
  })
  expect(bridge.session.setWorkParameters).toHaveBeenCalledTimes(2)
  fireEvent.press(view.getByLabelText("Device menu: Espresso machine"))
  fireEvent.press(view.getByLabelText("Extraction settings"))
  expect(await view.findByText("Settings saved · Pre-infusion time: 3")).toBeTruthy()
})

test("machine and scale battery indicators sit beside connection state and clear on disconnect", async () => {
  const machine = {
    id: "machine",
    name: "Machine",
    model: "PCM03SMAX" as const,
    category: "machine" as const,
    registered: true,
    state: "ready" as const,
    battery: 50,
    charging: true,
  }
  const scale = {
    id: "scale",
    name: "Scale",
    model: "DOT" as const,
    category: "scale" as const,
    registered: true,
    state: "ready" as const,
    battery: 100,
    full: true,
  }
  const bridge = nativeSession({ devices: [machine, scale] })
  const view = show(bridge.session)
  await loaded(bridge)
  const status = view.getAllByText("Connected")[0]
  expect(status.props.numberOfLines).toBe(1)
  const statusRow = StyleSheet.flatten(
    view.getByLabelText("Battery 50%, Charging").parent?.props.style,
  )
  expect(statusRow.flexDirection).toBe("row")
  expect(statusRow.flexWrap).not.toBe("wrap")
  expect(view.getByLabelText("Battery 50%, Charging")).toBeTruthy()
  expect(view.getByLabelText("Battery 100%, Fully charged")).toBeTruthy()
  expect(view.getByText("50%")).toBeTruthy()
  expect(view.getByText("100%")).toBeTruthy()
  expect(MaterialCommunityIcons).toHaveBeenCalledWith(
    expect.objectContaining({ name: "battery-charging-50" }),
    undefined,
  )
  expect(MaterialCommunityIcons).toHaveBeenCalledWith(
    expect.objectContaining({ name: "battery" }),
    undefined,
  )
  bridge.emit({
    devices: [
      { ...machine, battery: 20, charging: false },
      { ...scale, battery: 80, full: false },
    ],
  })
  expect(MaterialCommunityIcons).toHaveBeenCalledWith(
    expect.objectContaining({ name: "battery-20" }),
    undefined,
  )
  expect(MaterialCommunityIcons).toHaveBeenCalledWith(
    expect.objectContaining({ name: "battery-80" }),
    undefined,
  )
  bridge.emit({
    devices: [
      { ...machine, state: "disconnected" },
      { ...scale, battery: null, full: false },
    ],
  })
  expect(view.getByLabelText("Battery Not available")).toBeTruthy()
  expect(view.queryByText("50%")).toBeNull()
  expect(view.queryByText("100%")).toBeNull()
  bridge.emit({
    devices: [
      { ...machine, state: "disconnected" },
      { ...scale, state: "disconnected" },
    ],
  })
  expect(view.queryByLabelText(/Battery/)).toBeNull()
})

test("one failed automatic write discards all queued settings and allows a fresh edit", async () => {
  const bridge = nativeSession({
    devices: [
      {
        id: "machine",
        name: "Machine",
        model: "PCM03SMAX",
        category: "machine",
        registered: true,
        state: "ready",
        operation: "idle",
        temperatureSettings: {
          kind: "temperatureSettings",
          minWire: 100,
          maxWire: 204,
          presetWire: 197,
          raw: new Uint8Array(),
        },
        workParameters: {
          kind: "workParameters",
          pressure: { min: 0, max: 2, value: 0 },
          soaking: { min: 0, max: 10, value: 2 },
          standstill: { min: 0, max: 10, value: 3 },
          extended: false,
          raw: new Uint8Array(),
        },
      },
    ],
  })
  let fail!: (error: Error) => void
  jest.mocked(bridge.session.setTemperature).mockImplementationOnce(
    () =>
      new Promise<void>((_resolve, reject) => {
        fail = reject
      }),
  )
  const view = show(bridge.session)
  await loaded(bridge)
  fireEvent.press(view.getByLabelText("Device menu: Espresso machine"))
  fireEvent.press(view.getByLabelText("Extraction settings"))
  fireEvent.press(view.getByLabelText("Target temperature 93"))
  fireEvent.press(view.getByLabelText("Target temperature 94"))
  fireEvent(view.getByLabelText("Extraction pressure"), "accessibilityAction", {
    nativeEvent: { actionName: "increment" },
  })
  expect(bridge.session.setTemperature).toHaveBeenCalledTimes(1)
  await act(async () => {
    fail(new Error("Write rejected"))
  })
  await waitFor(() =>
    expect(
      view.getAllByText("Operation failed. Check the connection and settings.").length,
    ).toBeGreaterThan(0),
  )
  expect(bridge.session.setTemperature).toHaveBeenCalledTimes(1)
  expect(bridge.session.setWorkParameters).not.toHaveBeenCalled()
  expect(view.getAllByText("92 °C")).toBeTruthy()
  fireEvent.press(view.getByLabelText("Target temperature 95"))
  await view.findByText(/^Settings saved/)
  expect(bridge.session.setTemperature).toHaveBeenNthCalledWith(2, "machine", 95, "celsius")
  expect(bridge.session.setWorkParameters).not.toHaveBeenCalled()
})

test("preheat uses its own stop control and blocks the other machine functions", async () => {
  const machine = {
    id: "machine",
    name: "Machine",
    model: "PCM03SMAX" as const,
    category: "machine" as const,
    registered: true,
    state: "ready" as const,
    operation: "running" as const,
    operationMode: "hotExtraction" as const,
    machineState: 1,
    preheating: true,
    preheatTemperature: { value: 96, unit: "celsius" as const },
    temperatureSettings: {
      kind: "temperatureSettings" as const,
      minWire: 100,
      maxWire: 204,
      presetWire: 197,
      raw: new Uint8Array(),
    },
  }
  const bridge = nativeSession({ devices: [machine] })
  const view = show(bridge.session)
  await loaded(bridge)
  const stop = view.getByRole("button", { name: "Stop preheat" })
  expect(stop.props.accessibilityState.disabled).toBe(false)
  expect(view.queryByRole("button", { name: "Stop machine" })).toBeNull()
  for (const name of ["Start heated extraction", "Start hot water", "Start extraction"]) {
    const button = view.getByRole("button", { name })
    expect(button.props.accessibilityState.disabled).toBe(true)
    fireEvent.press(button)
  }
  expect(bridge.session.startOperation).not.toHaveBeenCalled()
  await act(async () => {
    fireEvent.press(stop)
  })
  expect(bridge.session.stopOperation).toHaveBeenCalledWith("machine")
  bridge.emit({
    devices: [{ ...machine, machineState: 0, operation: "idle", preheating: true }],
  })
  expect(view.getByRole("button", { name: "Restoring" }).props.accessibilityState.disabled).toBe(
    true,
  )
  bridge.emit({
    devices: [{ ...machine, machineState: 0, operation: "idle", preheating: false }],
  })
  expect(await view.findByText("Restored")).toBeTruthy()
})

test("the active function becomes stop while the other functions stay disabled", async () => {
  const machine = {
    id: "machine",
    name: "Machine",
    model: "PCM03SMAX" as const,
    category: "machine" as const,
    registered: true,
    state: "ready" as const,
  }
  const bridge = nativeSession({ devices: [machine] })
  const view = show(bridge.session)
  await loaded(bridge)
  const stop = () => view.getByRole("button", { name: "Stop machine" })
  for (const machineState of [null, 0, 2, 4, 6]) {
    bridge.emit({ devices: [{ ...machine, machineState }] })
    expect(view.queryByRole("button", { name: "Stop machine" })).toBeNull()
    for (const name of ["Start heated extraction", "Start hot water", "Start extraction"]) {
      expect(view.getByRole("button", { name }).props.accessibilityState.disabled).toBe(false)
    }
  }
  expect(bridge.session.stopOperation).not.toHaveBeenCalled()
  for (const [machineState, activeName] of [
    [1, "Start heated extraction"],
    [3, "Start extraction"],
    [5, "Start hot water"],
  ] as const) {
    bridge.emit({ devices: [{ ...machine, machineState }] })
    expect(stop().props.accessibilityState.disabled).toBe(false)
    for (const name of ["Start heated extraction", "Start hot water", "Start extraction"]) {
      if (name === activeName) {
        expect(view.queryByRole("button", { name })).toBeNull()
        continue
      }
      const button = view.getByRole("button", { name })
      expect(button.props.accessibilityState.disabled).toBe(true)
      fireEvent.press(button)
    }
    expect(bridge.session.startOperation).not.toHaveBeenCalled()
  }
  await act(async () => {
    fireEvent.press(stop())
  })
  expect(bridge.session.stopOperation).toHaveBeenCalledWith("machine")
})

test.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
])(
  "add buttons only show for missing categories (machine=%s, scale=%s)",
  async (hasMachine, hasScale) => {
    const machine = {
      id: "machine",
      name: "Machine",
      model: "PCM03" as const,
      category: "machine" as const,
      registered: true,
      state: "ready" as const,
    }
    const scale = {
      id: "scale",
      name: "Scale",
      model: "DOT" as const,
      category: "scale" as const,
      registered: true,
      state: "ready" as const,
    }
    const bridge = nativeSession({
      devices: [...(hasMachine ? [machine] : []), ...(hasScale ? [scale] : [])],
    })
    const view = show(bridge.session)
    await waitFor(() => expect(bridge.session.getState).toHaveBeenCalled())
    expect(!!view.queryByText("Add Espresso Machine")).toBe(!hasMachine)
    expect(!!view.queryByText("Add Scale")).toBe(!hasScale)
  },
)

test("Add Scale opens registration only for the missing scale category", async () => {
  const bridge = nativeSession({
    devices: [
      {
        id: "machine",
        name: "Machine",
        model: "PCM03",
        category: "machine",
        registered: true,
        state: "ready",
      },
    ],
    candidates: [
      { id: "other-machine", name: "Hi-t-2", rssi: -40, models: ["PCM03"] },
      { id: "scale", name: "Nearby scale", rssi: -40, models: ["DOT"] },
    ],
  })
  const view = show(bridge.session)
  await loaded(bridge)
  fireEvent.press(view.getByText("Add Scale"))
  await act(async () => {})
  expect(view.getByText("Nearby scale")).toBeTruthy()
  expect(view.queryByText("Hi-t-2")).toBeNull()
  expect(view.queryByText("Add Espresso Machine")).toBeNull()
})

test("connected machine and scale batteries are refreshed every ten seconds", async () => {
  jest.useFakeTimers()
  const machine = {
    id: "machine",
    name: "Machine",
    model: "PCM03SMAX" as const,
    category: "machine" as const,
    registered: true,
    state: "ready" as const,
    battery: 85,
  }
  const scale = {
    id: "scale",
    name: "Scale",
    model: "DOT" as const,
    category: "scale" as const,
    registered: true,
    state: "ready" as const,
    battery: 75,
  }
  const bridge = nativeSession({ devices: [machine, scale] })
  jest.mocked(bridge.session.refreshBattery).mockImplementation(async (id) => {
    const current = await bridge.session.getState()
    bridge.emit({
      devices: current.devices.map((device) =>
        device.id === id ? { ...device, battery: 100 } : device,
      ),
    })
  })
  const view = show(bridge.session)
  try {
    await act(async () => {})
    await act(async () => {
      jest.advanceTimersByTime(9999)
    })
    expect(bridge.session.refreshBattery).not.toHaveBeenCalled()
    await act(async () => {
      jest.advanceTimersByTime(1)
    })
    expect(bridge.session.refreshBattery).toHaveBeenCalledTimes(2)
    expect(bridge.session.refreshBattery).toHaveBeenCalledWith("machine")
    expect(bridge.session.refreshBattery).toHaveBeenCalledWith("scale")
    expect(view.getAllByText("100%")).toHaveLength(2)
    expect(view.queryByText("85%")).toBeNull()
    expect(view.queryByText("75%")).toBeNull()
    await act(async () => {
      jest.advanceTimersByTime(10000)
    })
    expect(bridge.session.refreshBattery).toHaveBeenCalledTimes(4)
    bridge.emit({
      devices: [
        { ...machine, commandPending: true },
        { ...scale, state: "disconnected" },
      ],
    })
    await act(async () => {
      jest.advanceTimersByTime(10000)
    })
    expect(bridge.session.refreshBattery).toHaveBeenCalledTimes(4)
    bridge.emit({ devices: [machine, { ...scale, state: "disconnected" }] })
    await act(async () => {
      jest.advanceTimersByTime(10000)
    })
    expect(bridge.session.refreshBattery).toHaveBeenCalledTimes(5)
    expect(bridge.session.reconnectSaved).not.toHaveBeenCalled()
  } finally {
    view.unmount()
    jest.useRealTimers()
  }
})

test("background transition does not reconnect and foreground return resumes equipment", async () => {
  let change: ((state: AppStateStatus) => void) | undefined
  const remove = jest.fn()
  const events = jest.spyOn(AppState, "addEventListener").mockImplementation((_type, callback) => {
    change = callback
    return { remove }
  })
  const bridge = nativeSession()
  const view = show(bridge.session)
  try {
    await act(async () => {})
    expect(bridge.session.resume).toHaveBeenCalledTimes(1)
    await act(async () => {
      change!("background")
    })
    expect(bridge.session.refreshBatteries).not.toHaveBeenCalled()
    expect(bridge.session.reconnectSaved).not.toHaveBeenCalled()
    await act(async () => {
      change!("active")
    })
    expect(bridge.session.resume).toHaveBeenCalledTimes(2)
  } finally {
    view.unmount()
    events.mockRestore()
  }
  expect(remove).toHaveBeenCalled()
})

test("background telemetry updates do not re-render until foreground return", async () => {
  let change: ((state: AppStateStatus) => void) | undefined
  const events = jest.spyOn(AppState, "addEventListener").mockImplementation((_type, callback) => {
    change = callback
    return { remove: jest.fn() }
  })
  const machine = {
    id: "machine",
    name: "Machine",
    model: "PCM03SMAX" as const,
    category: "machine" as const,
    registered: true,
    state: "ready" as const,
    temperature: 60,
    battery: 85,
  }
  const bridge = nativeSession({ devices: [machine] })
  const view = show(bridge.session)
  try {
    await loaded(bridge)
    expect(view.getByText("Connected")).toBeTruthy()
    await act(async () => {
      change!("background")
    })
    bridge.emit({
      devices: [{ ...machine, state: "disconnected", temperature: null, battery: null }],
    })
    expect(view.getByText("Connected")).toBeTruthy()
    expect(view.queryByText("Disconnected")).toBeNull()
    await act(async () => {
      change!("active")
    })
    expect(view.getByText("Disconnected")).toBeTruthy()
    expect(view.queryByText("Connected")).toBeNull()
  } finally {
    view.unmount()
    events.mockRestore()
  }
})

test("pulling the equipment cards reconnects saved devices and keeps the spinner until done", async () => {
  const bridge = nativeSession({
    devices: [
      {
        id: "machine",
        name: "Machine",
        model: "PCM03SMAX",
        category: "machine",
        registered: true,
        state: "ready",
      },
    ],
  })
  let finish!: () => void
  jest.mocked(bridge.session.reconnectSaved).mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      }),
  )
  const view = show(bridge.session)
  try {
    await act(async () => {})
    fireEvent(view.UNSAFE_getByType(RefreshControl), "refresh")
    expect(bridge.session.reconnectSaved).toHaveBeenCalledTimes(1)
    expect(view.UNSAFE_getByType(RefreshControl).props.refreshing).toBe(true)
    expect(view.UNSAFE_getByType(RefreshControl).props.enabled).toBe(true)
    const state = await bridge.session.getState()
    bridge.emit({ devices: state.devices.map((device) => ({ ...device, state: "connecting" })) })
    expect(view.UNSAFE_getByType(RefreshControl).props.refreshing).toBe(true)
    expect(view.UNSAFE_getByType(RefreshControl).props.enabled).toBe(true)
    await act(async () => finish())
    expect(view.UNSAFE_getByType(RefreshControl).props.refreshing).toBe(false)
  } finally {
    view.unmount()
  }
})

test.each(["connecting", "pairing", "verifying"] as const)(
  "a %s card hides old telemetry and controls",
  async (state) => {
    const bridge = nativeSession({
      devices: [
        {
          id: "machine",
          name: "Machine",
          model: "PCM03SMAX",
          category: "machine",
          registered: true,
          state,
          battery: 85,
          temperature: 60,
          machineState: 1,
          operation: "running",
        },
      ],
    })
    const view = show(bridge.session)
    await act(async () => {})
    expect(view.getByText("Connecting…")).toBeTruthy()
    expect(view.queryByText("85%")).toBeNull()
    expect(view.queryByText("60 °C")).toBeNull()
    expect(view.queryByRole("button", { name: "Connect" })).toBeNull()
    fireEvent.press(view.getByLabelText("Device menu: Espresso machine"))
    expect(view.getByRole("button", { name: "Unregister" }).props.accessibilityState.disabled).toBe(
      true,
    )
    expect(view.queryByRole("button", { name: "Stop machine" })).toBeNull()
    expect(view.queryByRole("button", { name: "Start heated extraction" })).toBeNull()
    view.unmount()
  },
)

test("the ten-second query timer runs only between connection and communication failure", async () => {
  jest.useFakeTimers()
  const scale = {
    id: "scale",
    name: "Scale",
    model: "DOT" as const,
    category: "scale" as const,
    registered: true,
    state: "disconnected" as const,
  }
  const bridge = nativeSession({ devices: [scale] })
  const view = show(bridge.session)
  try {
    await act(async () => {})
    await act(async () => {
      jest.advanceTimersByTime(30000)
    })
    expect(bridge.session.refreshBatteries).not.toHaveBeenCalled()
    bridge.emit({ devices: [{ ...scale, state: "ready" }] })
    await act(async () => {
      jest.advanceTimersByTime(9999)
    })
    expect(bridge.session.refreshBatteries).not.toHaveBeenCalled()
    await act(async () => {
      jest.advanceTimersByTime(1)
    })
    expect(bridge.session.refreshBatteries).toHaveBeenCalledTimes(1)
    bridge.emit({ devices: [scale] })
    await act(async () => {
      jest.advanceTimersByTime(30000)
    })
    expect(bridge.session.refreshBatteries).toHaveBeenCalledTimes(1)
    bridge.emit({ devices: [{ ...scale, state: "ready" }] })
    await act(async () => {
      jest.advanceTimersByTime(10000)
    })
    expect(bridge.session.refreshBatteries).toHaveBeenCalledTimes(2)
  } finally {
    view.unmount()
    jest.useRealTimers()
  }
})

test("registration lives in a dismissible modal and closing stops discovery", async () => {
  const bridge = nativeSession({
    candidates: [{ id: "scale", name: "Nearby scale", rssi: -40, models: ["DOT"] }],
  })
  const view = show(bridge.session)
  await act(async () => {})
  expect(view.queryByText("Nearby scale")).toBeNull()
  fireEvent.press(view.getByText("Add Scale"))
  await act(async () => {})
  expect(view.getByText("Nearby scale")).toBeTruthy()
  const visibleModal = view.UNSAFE_getAllByType(Modal).find((modal) => modal.props.visible)
  expect(visibleModal?.props.animationType).toBe("slide")
  expect(view.queryByText("Back to home")).toBeNull()
  fireEvent.press(view.getByTestId("sheet-scrim"))
  expect(bridge.session.stopScan).toHaveBeenCalledTimes(1)
  expect(view.queryByText("Nearby scale")).toBeNull()
  expect(view.getByText("Add Scale")).toBeTruthy()
  expect(view.queryByText("Find nearby devices")).toBeNull()
})

test.each(["ready", "disconnected", "failed", "connecting"] as const)(
  "unregister remains visible on a %s card",
  async (state) => {
    const bridge = nativeSession({
      devices: [
        { id: "scale", name: "Scale", model: "DOT", category: "scale", registered: true, state },
      ],
    })
    const view = show(bridge.session)
    await act(async () => {})
    fireEvent.press(view.getByLabelText("Device menu: Scale"))
    const remove = view.getByRole("button", { name: "Unregister" })
    expect(remove).toBeTruthy()
    expect(remove.props.accessibilityState.disabled).toBe(state === "connecting")
    view.unmount()
  },
)

test("registration can close while connecting so other screen actions remain available", async () => {
  const bridge = nativeSession({
    candidates: [{ id: "scale", name: "Nearby scale", rssi: -40, models: ["DOT"] }],
  })
  let finish!: () => void
  jest.mocked(bridge.session.selectDevice).mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      }),
  )
  const view = show(bridge.session)
  try {
    await act(async () => {})
    fireEvent.press(view.getByText("Add Scale"))
    await act(async () => {})
    await act(async () => {})
    fireEvent.press(view.getByText("Connect and register"))
    fireEvent.press(view.getByTestId("sheet-scrim"))
    expect(view.queryByText("Nearby scale")).toBeNull()
    fireEvent.press(view.getByRole("button", { name: "Language" }))
    expect(view.getByRole("radio", { name: "English" })).toBeTruthy()
  } finally {
    if (finish) await act(async () => finish())
    view.unmount()
  }
})

test("registration searches automatically and offers retry only after no devices are found", async () => {
  const bridge = nativeSession()
  jest.mocked(bridge.session.scan).mockImplementation(async () => {
    bridge.emit({ scanning: true })
  })
  const view = show(bridge.session)
  try {
    await act(async () => {})
    fireEvent.press(view.getByText("Add Scale"))
    await act(async () => {})
    await act(async () => {})
    expect(bridge.session.scan).toHaveBeenCalledTimes(1)
    expect(view.getByText("Searching…")).toBeTruthy()
    expect(view.queryByRole("button", { name: "Find nearby devices" })).toBeNull()
    bridge.emit({ scanning: false })
    fireEvent.press(view.getByRole("button", { name: "Find nearby devices" }))
    await act(async () => {})
    expect(bridge.session.scan).toHaveBeenCalledTimes(2)
    expect(view.queryByRole("button", { name: "Find nearby devices" })).toBeNull()
  } finally {
    view.unmount()
  }
})

test("card actions live in one menu and disconnect affects only the chosen device", async () => {
  const bridge = nativeSession({
    devices: [
      {
        id: "machine",
        name: "Machine",
        model: "PCM03SMAX",
        category: "machine",
        registered: true,
        state: "ready",
      },
      {
        id: "scale",
        name: "Scale",
        model: "DOT",
        category: "scale",
        registered: true,
        state: "ready",
      },
    ],
  })
  const view = show(bridge.session)
  try {
    await act(async () => {})
    expect(view.queryByRole("button", { name: "Extraction settings" })).toBeNull()
    expect(view.queryByRole("button", { name: "Unregister" })).toBeNull()
    fireEvent.press(view.getByLabelText("Device menu: Scale"))
    expect(view.queryByRole("button", { name: "Extraction settings" })).toBeNull()
    fireEvent.press(view.getByRole("button", { name: "Disconnect" }))
    expect(bridge.session.disconnectDevice).toHaveBeenCalledWith("scale")
    expect(bridge.session.disconnectDevice).toHaveBeenCalledTimes(1)
    expect(view.queryByRole("button", { name: "Disconnect" })).toBeNull()
  } finally {
    view.unmount()
  }
})

test("timer numbers reset only after starting and paused timers do not send another stop", async () => {
  const scale = {
    id: "scale",
    name: "Scale",
    model: "DOT" as const,
    category: "scale" as const,
    registered: true,
    state: "ready" as const,
    timerMode: true,
    timerSeconds: 0,
    timerRunning: false,
    timerPaused: false,
  }
  const bridge = nativeSession({ devices: [scale] })
  const view = show(bridge.session)
  try {
    await act(async () => {})
    expect(view.queryByRole("button", { name: /Stop and reset timer/ })).toBeNull()
    fireEvent.press(view.getByText("0.0 s"))
    expect(bridge.session.scaleAction).not.toHaveBeenCalled()
    bridge.emit({ devices: [{ ...scale, timerPaused: true, timerSeconds: 1.2 }] })
    fireEvent.press(view.getByRole("button", { name: "Stop and reset timer 1.2 s" }))
    await waitFor(() =>
      expect(bridge.session.scaleAction).toHaveBeenCalledWith("scale", "resetTimer"),
    )
    expect(bridge.session.scaleAction).toHaveBeenCalledTimes(1)
    bridge.emit({ devices: [scale] })
    expect(view.queryByRole("button", { name: /Stop and reset timer/ })).toBeNull()
  } finally {
    view.unmount()
  }
})

test("tapping timer numbers displays zero while stop and reset acknowledgements are still pending", async () => {
  const scale = {
    id: "scale",
    name: "Scale",
    model: "DOT" as const,
    category: "scale" as const,
    registered: true,
    state: "ready" as const,
    timerMode: true,
    timerSeconds: 12.3,
    timerRunning: true,
    timerPaused: false,
  }
  const bridge = nativeSession({ devices: [scale] })
  let releaseStop!: () => void
  let releaseReset!: () => void
  const stop = new Promise<void>((resolve) => {
    releaseStop = resolve
  })
  const reset = new Promise<void>((resolve) => {
    releaseReset = resolve
  })
  jest.mocked(bridge.session.scaleAction).mockImplementation(async (_id, action) => {
    if (action === "pauseTimer") await stop
    if (action === "resetTimer") await reset
  })
  const view = show(bridge.session)
  try {
    await act(async () => {})
    fireEvent.press(view.getByRole("button", { name: "Stop and reset timer 12.3 s" }))
    expect(view.getByText("0.0 s")).toBeTruthy()
    expect(view.queryByText("12.3 s")).toBeNull()
    expect(bridge.session.scaleAction).toHaveBeenCalledTimes(1)
    await act(async () => {
      releaseStop()
    })
    expect(bridge.session.scaleAction).toHaveBeenLastCalledWith("scale", "resetTimer")
    expect(view.getByText("0.0 s")).toBeTruthy()
    bridge.emit({ devices: [{ ...scale, timerSeconds: 0, timerRunning: false }] })
    await act(async () => {
      releaseReset()
    })
    expect(view.getByText("0.0 s")).toBeTruthy()
  } finally {
    await act(async () => {
      releaseStop()
      releaseReset()
    })
    view.unmount()
  }
})

test("a failed timer reset restores the latest reported time and does not send reset after a failed stop", async () => {
  const scale = {
    id: "scale",
    name: "Scale",
    model: "DOT" as const,
    category: "scale" as const,
    registered: true,
    state: "ready" as const,
    timerMode: true,
    timerSeconds: 12.3,
    timerRunning: true,
    timerPaused: false,
  }
  const bridge = nativeSession({ devices: [scale] })
  let fail!: (error: Error) => void
  jest.mocked(bridge.session.scaleAction).mockImplementation(
    () =>
      new Promise<void>((_resolve, reject) => {
        fail = reject
      }),
  )
  const view = show(bridge.session)
  try {
    await act(async () => {})
    fireEvent.press(view.getByRole("button", { name: "Stop and reset timer 12.3 s" }))
    expect(view.getByText("0.0 s")).toBeTruthy()
    bridge.emit({ devices: [{ ...scale, timerSeconds: 12.5 }] })
    expect(view.getByText("0.0 s")).toBeTruthy()
    await act(async () => {
      fail(new Error("No response"))
    })
    expect(view.getByText("12.5 s")).toBeTruthy()
    expect(bridge.session.scaleAction).toHaveBeenCalledTimes(1)
  } finally {
    view.unmount()
  }
})

test("an identified machine shows cached values while initial reads finish without enabling stale controls", async () => {
  const bridge = nativeSession({
    devices: [
      {
        id: "machine",
        name: "Machine",
        model: "PCM03SMAX",
        category: "machine",
        registered: true,
        state: "ready",
        initializing: true,
        temperature: 60,
        battery: 85,
      },
    ],
  })
  const view = show(bridge.session)
  try {
    await act(async () => {})
    expect(view.getByText("Connected")).toBeTruthy()
    expect(view.getByText("60 °C")).toBeTruthy()
    expect(view.getByText("85%")).toBeTruthy()
    expect(
      view.getByRole("button", { name: "Start extraction" }).props.accessibilityState.disabled,
    ).toBe(true)
    bridge.emit({
      devices: [
        {
          id: "machine",
          name: "Machine",
          model: "PCM03SMAX",
          category: "machine",
          registered: true,
          state: "ready",
          initializing: false,
          temperature: 61,
          battery: 90,
        },
      ],
    })
    expect(view.getByText("61 °C")).toBeTruthy()
    expect(view.getByText("90%")).toBeTruthy()
    expect(
      view.getByRole("button", { name: "Start extraction" }).props.accessibilityState.disabled,
    ).toBe(false)
  } finally {
    view.unmount()
  }
})

const connectedExtractionDevices: SessionSnapshot["devices"] = [
  {
    id: "machine",
    name: "Machine",
    model: "PCM03SMAX",
    category: "machine",
    registered: true,
    selected: true,
    state: "ready",
    operation: "idle",
  },
  {
    id: "scale",
    name: "Scale",
    model: "BASIC3",
    category: "scale",
    registered: true,
    selected: true,
    state: "ready",
    weightGrams: 0,
  },
]

const profileExtractionDevices: SessionSnapshot["devices"] = [
  {
    id: "machine",
    name: "Machine",
    model: "PCM03SMAX",
    category: "machine",
    registered: true,
    selected: true,
    state: "ready",
    operation: "idle",
    temperatureUnit: "fahrenheit",
    temperatureSettings: {
      kind: "temperatureSettings",
      minWire: 100,
      maxWire: 200,
      presetWire: 176,
      raw: new Uint8Array(),
    },
    workParameters: {
      kind: "workParameters",
      pressure: { min: 1, max: 9, value: 5 },
      soaking: { min: 0, max: 10, value: 2 },
      standstill: { min: 0, max: 10, value: 3 },
      extraction: { min: 10, max: 250, value: 50 },
      extended: true,
      raw: new Uint8Array(),
    },
    presets: [
      {
        id: "morning",
        createdAt: new Date().toISOString(),
        name: "Morning",
        wire: 196,
        unit: "celsius",
        parameters: { pressure: 7, soaking: 1, standstill: 2, extraction: 180 },
      },
    ],
    lastKnown: {
      automaticExtractionProfile: {
        presetId: "last-shot",
        name: "Last shot",
        wire: 199,
        unit: "celsius",
        parameters: { pressure: 8, soaking: 0, standstill: 0, extraction: 200 },
      },
    },
  },
  {
    id: "scale",
    name: "Scale",
    model: "BASIC3",
    category: "scale",
    registered: true,
    selected: true,
    state: "ready",
    weightGrams: 0,
  },
]

test("tapping a scale weight between 10 and 22 g saves it as the automatic extraction dose", async () => {
  const bridge = nativeSession({
    devices: connectedExtractionDevices.map((device) =>
      device.category === "scale" ? { ...device, weightGrams: 18.4 } : device,
    ),
  })
  const view = show(bridge.session)
  await loaded(bridge)
  fireEvent.press(view.getByRole("button", { name: "Weight 18.4 g" }))
  expect(view.getByText("Dose set · 18.4 g")).toBeTruthy()
  fireEvent.press(view.getByRole("tab", { name: "Automatic extraction" }))
  expect(view.getByDisplayValue("18.4")).toBeTruthy()
  expect(view.getByDisplayValue("36.8")).toBeTruthy()
})

test.each([10, 22])("a scale weight of %s g can set the dose", async (grams) => {
  const bridge = nativeSession({
    devices: connectedExtractionDevices.map((device) =>
      device.category === "scale" ? { ...device, weightGrams: grams } : device,
    ),
  })
  const view = show(bridge.session)
  await loaded(bridge)
  fireEvent.press(view.getByRole("button", { name: `Weight ${grams.toFixed(1)} g` }))
  expect(view.getByText(`Dose set · ${grams.toFixed(1)} g`)).toBeTruthy()
})

test.each([9.9, 22.1])("a scale weight of %s g is not tappable for the dose", async (grams) => {
  const bridge = nativeSession({
    devices: connectedExtractionDevices.map((device) =>
      device.category === "scale" ? { ...device, weightGrams: grams } : device,
    ),
  })
  const view = show(bridge.session)
  await loaded(bridge)
  expect(view.queryByRole("button", { name: `Weight ${grams.toFixed(1)} g` })).toBeNull()
  expect(view.getByText(`${grams.toFixed(1)} g`)).toBeTruthy()
  expect(storage.getString(doseStorageKey)).toBeUndefined()
})

test.each([
  "both missing",
  "machine missing",
  "scale missing",
  "machine disconnected",
  "scale connecting",
])("automatic extraction shows the connection placeholder when %s", async (condition) => {
  const devices =
    condition === "both missing"
      ? []
      : connectedExtractionDevices
          .filter((d) => condition !== `${d.category} missing`)
          .map((d) => ({
            ...d,
            state:
              condition === `${d.category} disconnected`
                ? ("disconnected" as const)
                : condition === `${d.category} connecting`
                  ? ("connecting" as const)
                  : d.state,
          }))
  const bridge = nativeSession({ devices })
  const view = show(bridge.session)
  await act(async () => {})
  fireEvent.press(view.getByRole("tab", { name: "Automatic extraction" }))
  expect(view.getByText("Device connections required")).toBeTruthy()
  expect(view.queryByText("Dose (g)")).toBeNull()
  expect(view.queryByText("Start extraction")).toBeNull()
  fireEvent.press(view.getByRole("button", { name: "Connect devices" }))
  expect(view.getByRole("tab", { name: "Equipment" }).props.accessibilityState.selected).toBe(true)
  expect(bridge.session.startAutomaticExtraction).not.toHaveBeenCalled()
})

test("automatic extraction responds to connection changes without losing the entered dose", async () => {
  const bridge = nativeSession({ devices: [] })
  const view = show(bridge.session)
  await act(async () => {})
  fireEvent.press(view.getByRole("tab", { name: "Automatic extraction" }))
  expect(view.getByTestId("automatic-connection-placeholder")).toBeTruthy()
  bridge.emit({ devices: connectedExtractionDevices })
  expect(view.queryByTestId("automatic-connection-placeholder")).toBeNull()
  fireEvent.changeText(view.getByDisplayValue("18.0"), "20")
  bridge.emit({ devices: connectedExtractionDevices.map((d) => ({ ...d, state: "disconnected" })) })
  expect(view.getByTestId("automatic-connection-placeholder")).toBeTruthy()
  expect(view.queryByText("Dose (g)")).toBeNull()
  bridge.emit({ devices: connectedExtractionDevices })
  expect(view.getByDisplayValue("20")).toBeTruthy()
  expect(view.getByDisplayValue("40.0")).toBeTruthy()
  fireEvent.changeText(view.getByDisplayValue("20"), "18")
})

test("dose steppers snap to the next 0.5 step instead of offsetting the value", async () => {
  const bridge = nativeSession({ devices: connectedExtractionDevices })
  const view = show(bridge.session)
  await act(async () => {})
  fireEvent.press(view.getByRole("tab", { name: "Automatic extraction" }))
  await view.findByText("Target yield (g)")
  fireEvent.changeText(view.getByDisplayValue("18.0"), "18.3")
  fireEvent.press(view.getByLabelText("Increase dose"))
  expect(view.getByDisplayValue("18.5")).toBeTruthy()
  fireEvent.press(view.getByLabelText("Decrease dose"))
  expect(view.getByDisplayValue("18.0")).toBeTruthy()
  fireEvent.changeText(view.getByDisplayValue("18.0"), "18")
})

test.each(["commandPending", "running"] as const)(
  "automatic setup stays visible while the connected machine is busy (%s)",
  async (busy) => {
    const bridge = nativeSession({ devices: connectedExtractionDevices })
    const view = show(bridge.session)
    await loaded(bridge)
    fireEvent.press(view.getByRole("tab", { name: "Automatic extraction" }))
    await view.findByText("Dose (g)")
    bridge.emit({
      devices: connectedExtractionDevices.map((device) =>
        device.category === "machine"
          ? busy === "commandPending"
            ? { ...device, commandPending: true }
            : { ...device, operation: "running" as const }
          : device,
      ),
    })
    expect(view.queryByTestId("automatic-connection-placeholder")).toBeNull()
    expect(view.getByText("Dose (g)")).toBeTruthy()
    expect(
      view.getByRole("button", { name: "Start extraction" }).props.accessibilityState.disabled,
    ).toBe(true)
  },
)

test("the automatic extraction tab starts with selected equipment and preserves the equipment tab", async () => {
  const bridge = nativeSession({
    devices: [
      {
        id: "machine",
        name: "Machine",
        model: "PCM03SMAX",
        category: "machine",
        registered: true,
        selected: true,
        state: "ready",
        operation: "idle",
      },
      {
        id: "scale",
        name: "Scale",
        model: "BASIC3",
        category: "scale",
        registered: true,
        selected: true,
        state: "ready",
        weightGrams: 0,
      },
    ],
  })
  const view = show(bridge.session)
  await act(async () => {})
  fireEvent.press(view.getByRole("tab", { name: "Automatic extraction" }))
  await view.findByText("Target yield (g)")
  fireEvent.changeText(view.getByDisplayValue("18.0"), "20")
  expect(view.getByDisplayValue("40.0")).toBeTruthy()
  fireEvent.changeText(view.getByDisplayValue("40.0"), "42")
  fireEvent.press(view.getByText("Start extraction"))
  await waitFor(() =>
    expect(bridge.session.startAutomaticExtraction).toHaveBeenCalledWith(
      expect.objectContaining({
        machineId: "machine",
        scaleId: "scale",
        doseGrams: 20,
        targetGrams: 42,
        mode: "hotExtraction",
      }),
    ),
  )
  fireEvent.press(view.getByRole("tab", { name: "Equipment" }))
  expect(view.getByTestId("page-title").props.children).toBe("Equipment")
  expect(bridge.session.stopAutomaticExtraction).not.toHaveBeenCalled()
})

test("automatic extraction loads the last preset profile and shows live progress in a modal", async () => {
  const bridge = nativeSession({ devices: profileExtractionDevices })
  const view = show(bridge.session)
  await act(async () => {})
  fireEvent.press(view.getByRole("tab", { name: "Automatic extraction" }))
  await view.findByText("Target yield (g)")
  expect(view.getByTestId("automatic-recipe-temperature").props.children).toBe("93°C")
  expect(view.getByTestId("automatic-recipe-pressure").props.children).toBe("8")
  expect(view.getByTestId("automatic-recipe-time").props.children).toBe("200 s")
  expect(view.queryByLabelText("Automatic extraction menu")).toBeNull()
  fireEvent.press(view.getByLabelText("Load preset"))
  fireEvent.press(await view.findByRole("button", { name: "Load preset: Morning" }))
  await waitFor(() =>
    expect(bridge.session.selectAutomaticExtractionPreset).toHaveBeenCalledWith(
      "machine",
      "morning",
    ),
  )
  expect(view.getByTestId("automatic-recipe-temperature").props.children).toBe("91°C")
  expect(view.getByTestId("automatic-recipe-pressure").props.children).toBe("7")
  expect(view.getByTestId("automatic-recipe-time").props.children).toBe("180 s")
  expect(bridge.session.applyPreset).not.toHaveBeenCalled()
  await waitFor(() =>
    expect(
      view.getByRole("button", { name: "Start extraction" }).props.accessibilityState.disabled,
    ).toBe(false),
  )
  fireEvent.press(view.getByRole("button", { name: "Start extraction" }))
  await waitFor(() =>
    expect(bridge.session.startAutomaticExtraction).toHaveBeenCalledWith(
      expect.objectContaining({
        machineId: "machine",
        profile: expect.objectContaining({
          presetId: "morning",
          name: "Morning",
          parameters: { pressure: 7, soaking: 1, standstill: 2, extraction: 180 },
        }),
      }),
    ),
  )
  const shot: ExtractionSummary = {
    id: "profile-live",
    machineId: "machine",
    scaleId: "scale",
    machineModel: "PCM03SMAX",
    scaleModel: "BASIC3",
    doseGrams: 18,
    targetGrams: 36,
    mode: "hotExtraction",
    startedAt: new Date().toISOString(),
    phase: "preparing",
    durationMs: 0,
    weightGrams: 0,
    controlFlow: null,
    predictedFinalGrams: null,
    stopConfirmed: false,
    model: exampleExtraction().summary.model,
    modelKey: "test",
    learningApplied: false,
    sampleCount: 0,
  }
  bridge.emit({ automaticExtraction: shot, automaticExtractionSamples: [] })
  expect(await view.findByText("Extraction progress")).toBeTruthy()
  expect(view.queryByText("Applied extraction settings")).toBeNull()
  expect(view.getByText("Taring scale and checking zero…")).toBeTruthy()
  bridge.emit({ automaticExtraction: { ...shot, phase: "completed" } })
  await waitFor(() => expect(view.queryByText("Extraction progress")).toBeNull())
})

test("heated automatic extraction shows a cooling sheet while waiting for the target", async () => {
  const devices = profileExtractionDevices.map((device) => {
    if (device.category !== "machine" || !device.temperatureSettings) return device
    return {
      ...device,
      temperatureUnit: "celsius" as const,
      temperature: 96,
      temperatureSettings: { ...device.temperatureSettings, presetWire: 199 },
    }
  })
  const bridge = nativeSession({ devices })
  let finishStart: () => void = () => {}
  bridge.session.startAutomaticExtraction = jest.fn(
    () =>
      new Promise<void>((resolve) => {
        finishStart = resolve
      }),
  )
  const view = show(bridge.session)
  await act(async () => {})
  fireEvent.press(view.getByRole("tab", { name: "Automatic extraction" }))
  await view.findByText("Target yield (g)")
  fireEvent.press(view.getByText("Start extraction"))
  expect(await view.findByTestId("automatic-cooling")).toBeTruthy()
  expect(view.getByTestId("automatic-cooling-temperature")).toHaveTextContent("96°C")
  expect(view.getByTestId("automatic-cooling-target-temperature")).toHaveTextContent("93°C")
  bridge.emit({
    devices: devices.map((device) =>
      device.category === "machine" ? { ...device, temperature: 93 } : device,
    ),
  })
  await waitFor(() => expect(view.queryByTestId("automatic-cooling")).toBeNull())
  await act(async () => {
    finishStart()
  })
  view.unmount()
})

test("automatic extraction edits its phone-side profile without writing the machine", async () => {
  const bridge = nativeSession({ devices: profileExtractionDevices })
  const view = show(bridge.session)
  await act(async () => {})
  fireEvent.press(view.getByRole("tab", { name: "Automatic extraction" }))
  await view.findByText("Target yield (g)")
  fireEvent.press(view.getByLabelText("Extraction temperature: 93°C"))
  expect(await view.findByText("Automatic extraction settings")).toBeTruthy()
  fireEvent.press(view.getByRole("button", { name: "Save" }))
  await waitFor(() =>
    expect(bridge.session.setAutomaticExtractionProfile).toHaveBeenCalledWith("machine", {
      wire: 199,
      unit: "celsius",
      parameters: { pressure: 8, soaking: 0, standstill: 0, extraction: 200 },
    }),
  )
  expect(bridge.session.setWorkParameters).not.toHaveBeenCalled()
  expect(bridge.session.setTemperature).not.toHaveBeenCalled()
  await waitFor(() => expect(view.queryByText("Automatic extraction settings")).toBeNull())
})

test("automatic extraction captures the current settings on first use", async () => {
  const [machine, scale] = profileExtractionDevices
  const bridge = nativeSession({
    devices: [
      {
        ...machine,
        automaticExtractionProfile: undefined,
        lastKnown: undefined,
      },
      scale,
    ],
  })
  const view = show(bridge.session)
  await act(async () => {})
  fireEvent.press(view.getByRole("tab", { name: "Automatic extraction" }))
  await view.findByText("Target yield (g)")
  await waitFor(() =>
    expect(bridge.session.ensureAutomaticExtractionProfile).toHaveBeenCalledWith("machine"),
  )
  expect(view.getByTestId("automatic-recipe-temperature").props.children).toBe("176°F")
  expect(view.getByTestId("automatic-recipe-pressure").props.children).toBe("5")
  expect(view.getByTestId("automatic-recipe-time").props.children).toBe("50 s")
})

test("a dev app starts automatic extraction without a scale", async () => {
  const bridge = nativeSession({
    devMode: true,
    devices: [profileExtractionDevices[0]],
  })
  const view = show(bridge.session)
  await act(async () => {})
  fireEvent.press(view.getByRole("tab", { name: "Automatic extraction" }))
  await view.findByText("Target yield (g)")
  expect(view.queryByTestId("automatic-connection-placeholder")).toBeNull()
  expect(view.getByTestId("dev-badge")).toBeTruthy()
  expect(view.queryByText(/Connect a machine and scale/)).toBeNull()
  await waitFor(() =>
    expect(
      view.getByRole("button", { name: "Start extraction" }).props.accessibilityState.disabled,
    ).toBe(false),
  )
  fireEvent.press(view.getByRole("button", { name: "Start extraction" }))
  await waitFor(() =>
    expect(bridge.session.startAutomaticExtraction).toHaveBeenCalledWith(
      expect.objectContaining({
        machineId: "machine",
        scaleId: "dev-simulation",
      }),
    ),
  )
})

test("a dev app starts automatic extraction without any connected device", async () => {
  const bridge = nativeSession({ devMode: true, devices: [] })
  const view = show(bridge.session)
  await act(async () => {})
  fireEvent.press(view.getByRole("tab", { name: "Automatic extraction" }))
  await view.findByText("Target yield (g)")
  expect(view.queryByTestId("automatic-connection-placeholder")).toBeNull()
  expect(view.getByTestId("automatic-recipe-temperature").props.children).toBe("93°C")
  expect(view.getByTestId("automatic-recipe-pressure").props.children).toBe("8")
  expect(view.getByTestId("automatic-recipe-time").props.children).toBe("200 s")
  expect(view.getByTestId("dev-badge")).toBeTruthy()
  expect(view.queryByText(/Connect a machine and scale/)).toBeNull()
  await waitFor(() =>
    expect(
      view.getByRole("button", { name: "Start extraction" }).props.accessibilityState.disabled,
    ).toBe(false),
  )
  fireEvent.press(view.getByRole("button", { name: "Start extraction" }))
  await waitFor(() =>
    expect(bridge.session.startAutomaticExtraction).toHaveBeenCalledWith(
      expect.objectContaining({
        machineId: "dev-machine",
        scaleId: "dev-simulation",
        profile: expect.objectContaining({
          wire: 199,
          unit: "celsius",
          parameters: { pressure: 8, soaking: 0, standstill: 0, extraction: 200 },
        }),
      }),
    ),
  )
})

test("a release app does not show the Dev badge", async () => {
  const bridge = nativeSession()
  const view = show(bridge.session)
  await act(async () => {})
  expect(view.queryByTestId("dev-badge")).toBeNull()
})

test("a release app without a stored profile shows no dev default settings", async () => {
  const bridge = nativeSession({ devices: connectedExtractionDevices })
  const view = show(bridge.session)
  await act(async () => {})
  fireEvent.press(view.getByRole("tab", { name: "Automatic extraction" }))
  await view.findByText("Target yield (g)")
  expect(view.getByTestId("automatic-recipe-temperature").props.children).toBe("—")
  expect(view.getByTestId("automatic-recipe-pressure").props.children).toBe("—")
  expect(view.getByTestId("automatic-recipe-time").props.children).toBe("—")
  expect(view.queryByText("Dev default settings")).toBeNull()
  fireEvent.press(view.getByLabelText("Extraction temperature: —"))
  expect(view.queryByText("Automatic extraction settings")).toBeNull()
})

test("a dev simulation updates the scale reading from the synthetic yield", async () => {
  const shot: ExtractionSummary = {
    id: "dev-live",
    machineId: "dev-machine",
    scaleId: "dev-simulation",
    machineModel: "PCM03SMAX",
    scaleModel: "BASIC3",
    doseGrams: 18,
    targetGrams: 36,
    mode: "onlyExtraction",
    startedAt: new Date().toISOString(),
    phase: "extracting",
    durationMs: 1000,
    weightGrams: 3.2,
    controlFlow: 2.4,
    predictedFinalGrams: 7.6,
    stopConfirmed: false,
    model: exampleExtraction().summary.model,
    modelKey: "test",
    learningApplied: false,
    sampleCount: 2,
  }
  const bridge = nativeSession({
    devMode: true,
    devices: [],
    automaticExtraction: shot,
    automaticExtractionSamples: [],
  })
  const view = show(bridge.session)
  await act(async () => {})
  fireEvent.press(view.getByRole("tab", { name: "Automatic extraction" }))
  await act(async () => {})
  expect(view.getByText("Extraction progress")).toBeTruthy()
  expect(view.getByTestId("automatic-yield").props.children).toBe("3.2 g")
  fireEvent.press(view.getByTestId("sheet-scrim"))
  expect(view.getByText("Extraction progress")).toBeTruthy()
  bridge.emit({
    automaticExtraction: { ...shot, durationMs: 1400, weightGrams: 4.1, controlFlow: 2.8 },
  })
  expect(view.getByTestId("automatic-yield").props.children).toBe("4.1 g")
  expect(view.getByTestId("automatic-flow").props.children).toBe("2.8 g/s")
  bridge.emit({
    automaticExtraction: { ...shot, phase: "completed", weightGrams: 36, finalGrams: 36 },
  })
  await act(async () => {})
  fireEvent.press(view.getByRole("button", { name: "Back to setup" }))
  expect(view.getByLabelText("Scale: 0.0 g")).toBeTruthy()
})

test("automatic extraction activates keep awake until complete, fault or clear", async () => {
  const activate = jest.mocked(activateKeepAwakeAsync)
  const deactivate = jest.mocked(deactivateKeepAwake)
  const shot: ExtractionSummary = {
    ...exampleExtraction().summary,
    id: "awake-shot",
    phase: "extracting",
  }
  const bridge = nativeSession()
  const view = show(bridge.session)
  try {
    await act(async () => {})
    expect(activate).not.toHaveBeenCalled()
    bridge.emit({ automaticExtraction: shot })
    await act(async () => {})
    expect(activate).toHaveBeenCalledTimes(1)
    expect(activate).toHaveBeenLastCalledWith(ACTIVE_WORK_KEEP_AWAKE_TAG)
    bridge.emit({ automaticExtraction: { ...shot, phase: "completed" } })
    await act(async () => {})
    expect(deactivate).toHaveBeenCalledWith(ACTIVE_WORK_KEEP_AWAKE_TAG)
    activate.mockClear()
    deactivate.mockClear()
    bridge.emit({ automaticExtraction: { ...shot, id: "awake-fault", phase: "extracting" } })
    await act(async () => {})
    expect(activate).toHaveBeenCalledTimes(1)
    bridge.emit({ automaticExtraction: { ...shot, id: "awake-fault", phase: "fault" } })
    await act(async () => {})
    expect(deactivate).toHaveBeenCalledTimes(1)
    activate.mockClear()
    deactivate.mockClear()
    bridge.emit({ automaticExtraction: { ...shot, id: "awake-clear", phase: "extracting" } })
    await act(async () => {})
    expect(activate).toHaveBeenCalledTimes(1)
    bridge.emit({ automaticExtraction: undefined })
    await act(async () => {})
    expect(deactivate).toHaveBeenCalledTimes(1)
  } finally {
    view.unmount()
  }
})

test("machine work keeps awake through start, run, stop, cancel and preheat restore", async () => {
  const activate = jest.mocked(activateKeepAwakeAsync)
  const deactivate = jest.mocked(deactivateKeepAwake)
  const machine = {
    id: "machine",
    name: "Machine",
    model: "PCM03SMAX" as const,
    category: "machine" as const,
    registered: true,
    state: "ready" as const,
  }
  const bridge = nativeSession({ devices: [machine] })
  const view = show(bridge.session)
  try {
    await act(async () => {})
    expect(activate).not.toHaveBeenCalled()
    bridge.emit({ devices: [{ ...machine, commandPending: true }] })
    await act(async () => {})
    expect(activate).toHaveBeenCalledTimes(1)
    for (const operation of ["starting", "running", "stopping", "checkDevice"] as const) {
      bridge.emit({ devices: [{ ...machine, operation }] })
      await act(async () => {})
      expect(activate).toHaveBeenCalledTimes(1)
      expect(deactivate).not.toHaveBeenCalled()
    }
    bridge.emit({ devices: [{ ...machine, operation: "idle" }] })
    await act(async () => {})
    expect(deactivate).toHaveBeenCalledTimes(1)
    activate.mockClear()
    deactivate.mockClear()
    bridge.emit({ devices: [{ ...machine, preheating: true }] })
    await act(async () => {})
    expect(activate).toHaveBeenCalledTimes(1)
    bridge.emit({ devices: [{ ...machine, operation: "idle", preheating: true }] })
    await act(async () => {})
    expect(activate).toHaveBeenCalledTimes(1)
    bridge.emit({ devices: [{ ...machine, preheating: false }] })
    await act(async () => {})
    expect(deactivate).toHaveBeenCalledTimes(1)
  } finally {
    view.unmount()
  }
})

test("background releases keep awake and foreground restores it while work remains active", async () => {
  let change: ((state: AppStateStatus) => void) | undefined
  const events = jest.spyOn(AppState, "addEventListener").mockImplementation((_type, callback) => {
    change = callback
    return { remove: jest.fn() }
  })
  const activate = jest.mocked(activateKeepAwakeAsync)
  const deactivate = jest.mocked(deactivateKeepAwake)
  const machine = {
    id: "machine",
    name: "Machine",
    model: "PCM03SMAX" as const,
    category: "machine" as const,
    registered: true,
    state: "ready" as const,
    operation: "running" as const,
  }
  const bridge = nativeSession({ devices: [machine] })
  const view = show(bridge.session)
  try {
    await act(async () => {})
    expect(activate).toHaveBeenCalledTimes(1)
    await act(async () => {
      change!("background")
    })
    expect(deactivate).toHaveBeenCalledWith(ACTIVE_WORK_KEEP_AWAKE_TAG)
    activate.mockClear()
    await act(async () => {
      change!("active")
    })
    expect(activate).toHaveBeenCalledTimes(1)
  } finally {
    view.unmount()
    events.mockRestore()
  }
})

test("leaving the foreground requests a stop through the session controller", async () => {
  const bridge = nativeSession()
  const view = show(bridge.session)
  await act(async () => {})
  const callback = jest.mocked(AppState.addEventListener).mock.calls.at(-1)![1]
  await act(async () => callback("background"))
  expect(bridge.session.suspendAutomaticExtraction).toHaveBeenCalledTimes(1)
  view.unmount()
})

test("automatic extraction renders live yield, flow and curves without waiting for a stored checkpoint", async () => {
  const shot: ExtractionSummary = {
    id: "live",
    machineId: "machine",
    scaleId: "scale",
    machineModel: "PCM03SMAX",
    scaleModel: "BASIC3",
    doseGrams: 18,
    targetGrams: 36,
    mode: "onlyExtraction",
    startedAt: new Date().toISOString(),
    phase: "extracting",
    durationMs: 1000,
    weightGrams: 3.2,
    controlFlow: 2.8,
    predictedFinalGrams: 7.6,
    stopConfirmed: false,
    model: exampleExtraction().summary.model,
    modelKey: "test",
    learningApplied: false,
    sampleCount: 2,
  }
  const samples = [
    {
      elapsedMs: 1000,
      weightGrams: 3.2,
      reportedFlow: 2.8,
      controlFlow: 2.8,
      predictedFinalGrams: 7.6,
    },
  ]
  const bridge = nativeSession({
    devices: connectedExtractionDevices,
    automaticExtraction: shot,
    automaticExtractionSamples: samples,
  })
  const view = show(bridge.session)
  await act(async () => {})
  fireEvent.press(view.getByRole("tab", { name: "Automatic extraction" }))
  await act(async () => {})
  bridge.emit({ automaticExtraction: { ...shot, phase: "measuring" } })
  expect(view.getByText("Measuring communication response…")).toBeTruthy()
  expect(
    view.getByTestId("automatic-start", { includeHiddenElements: true }).props.accessibilityState
      .disabled,
  ).toBe(true)
  bridge.emit({ automaticExtraction: { ...shot, phase: "fault", reason: "preflightFailed" } })
  expect(view.getByText("Communication check failed. Extraction was not started.")).toBeTruthy()
  bridge.emit({ automaticExtraction: shot })
  expect(view.getByText("3.2 g")).toBeTruthy()
  expect(view.getByText("2.8 g/s")).toBeTruthy()
  expect(view.getByLabelText("yield curve")).toBeTruthy()
  expect(view.getByLabelText("flow curve")).toBeTruthy()
  bridge.emit({
    automaticExtraction: { ...shot, weightGrams: 4.1, controlFlow: 3.1 },
    automaticExtractionSamples: [
      ...samples,
      { ...samples[0], elapsedMs: 1300, weightGrams: 4.1, controlFlow: 3.1 },
    ],
  })
  expect(view.getByText("4.1 g")).toBeTruthy()
  expect(view.getByText("3.1 g/s")).toBeTruthy()
  fireEvent.press(view.getByRole("button", { name: "Stop extraction" }))
  await waitFor(() => expect(bridge.session.stopAutomaticExtraction).toHaveBeenCalledTimes(1))
})

test("completed extraction keeps its live graph until Back to setup is pressed", async () => {
  const shot: ExtractionSummary = {
    id: "completion-result-view",
    machineId: "machine",
    scaleId: "scale",
    machineModel: "PCM03SMAX",
    scaleModel: "BASIC3",
    doseGrams: 18,
    targetGrams: 36,
    mode: "onlyExtraction",
    startedAt: new Date().toISOString(),
    phase: "extracting",
    durationMs: 1000,
    weightGrams: 3.2,
    controlFlow: 2.8,
    predictedFinalGrams: 7.6,
    stopConfirmed: false,
    model: exampleExtraction().summary.model,
    modelKey: "test",
    learningApplied: false,
    sampleCount: 1,
  }
  const samples = [
    {
      elapsedMs: 1000,
      weightGrams: 3.2,
      reportedFlow: 2.8,
      controlFlow: 2.8,
      predictedFinalGrams: 7.6,
    },
  ]
  const bridge = nativeSession({
    devices: connectedExtractionDevices,
    automaticExtraction: shot,
    automaticExtractionSamples: samples,
  })
  const view = show(bridge.session)
  await act(async () => {})
  fireEvent.press(view.getByRole("tab", { name: "Automatic extraction" }))
  await act(async () => {})
  const graph = view.getByLabelText("Yield and Flow graph")
  bridge.emit({
    automaticExtraction: {
      ...shot,
      phase: "completed",
      weightGrams: 36,
      finalGrams: 36,
      controlFlow: 0,
      predictedFinalGrams: 36,
      errorGrams: 0,
      stopConfirmed: true,
      learningApplied: true,
    },
    automaticExtractionSamples: [
      ...samples,
      { ...samples[0], elapsedMs: 20000, weightGrams: 36, reportedFlow: 0, controlFlow: 0 },
    ],
  })
  await act(async () => {})
  expect(view.getByLabelText("Yield and Flow graph")).toBe(graph)
  expect(view.getByTestId("automatic-yield").props.children).toBe("36.0 g")
  expect(view.getByText("0.0 g/s")).toBeTruthy()
  expect(view.getByText("Complete")).toBeTruthy()
  expect(view.getByText("Extraction result")).toBeTruthy()
  expect(view.getByLabelText("Used for learning")).toBeTruthy()
  expect(view.getByText("Extraction error")).toBeTruthy()
  expect(view.getByText("Dose / target")).toBeTruthy()
  expect(view.getByText("Predicted final")).toBeTruthy()
  fireEvent.press(view.getByRole("button", { name: "Back to setup" }))
  expect(view.getByText("Dose (g)")).toBeTruthy()
  expect(view.getByText("Target yield (g)")).toBeTruthy()
  expect(view.getByText("Start extraction")).toBeTruthy()
  expect(view.queryByLabelText("Yield and Flow graph")).toBeNull()
  expect(bridge.session.stopAutomaticExtraction).not.toHaveBeenCalled()
  fireEvent.press(view.getByRole("tab", { name: "Equipment" }))
  fireEvent.press(view.getByRole("tab", { name: "Automatic extraction" }))
  await act(async () => {})
  expect(view.getByText("Dose (g)")).toBeTruthy()
  expect(view.queryByText("Complete")).toBeNull()
  bridge.emit({
    automaticExtraction: { ...shot, id: "next-extraction-result-view" },
    automaticExtractionSamples: samples,
  })
  await act(async () => {})
  expect(view.getByLabelText("Yield and Flow graph")).toBeTruthy()
  expect(
    view.getByTestId("automatic-start", { includeHiddenElements: true }).props.accessibilityState
      .disabled,
  ).toBe(true)
})

test("extraction history opens from the header into a modal with a synthetic example and detail graph", async () => {
  const bridge = nativeSession()
  const view = show(bridge.session)
  await act(async () => {})
  fireEvent.press(view.getByRole("tab", { name: "Automatic extraction" }))
  await act(async () => {})
  expect(view.queryByText("Extraction history")).toBeNull()
  fireEvent.press(view.getByRole("button", { name: "Extraction history" }))
  await view.findByRole("button", { name: "Example extraction" })
  expect(view.getByText("Extraction history")).toBeTruthy()
  fireEvent.press(view.getByRole("button", { name: "Example extraction" }))
  await view.findByLabelText("Excluded from learning")
  expect(view.getByLabelText("Yield and Flow graph")).toBeTruthy()
  expect(view.getByLabelText("Final yield 36.0 g")).toBeTruthy()
  expect(view.getByLabelText("Excluded from learning")).toBeTruthy()
  fireEvent.press(view.getByRole("button", { name: "Back to history" }))
  await view.findByRole("button", { name: "Example extraction" })
  fireEvent.press(view.getByTestId("sheet-scrim"))
  expect(view.queryByText("Extraction history")).toBeNull()
  expect(view.getByText("Device connections required")).toBeTruthy()
  expect(bridge.session.startAutomaticExtraction).not.toHaveBeenCalled()
  expect(bridge.session.stopAutomaticExtraction).not.toHaveBeenCalled()
})

test.each([true, false])(
  "failed extraction can be saved explicitly with connected=%s",
  async (connected) => {
    const record = exampleExtraction()
    record.summary = {
      ...record.summary,
      id: "failed-save",
      phase: "fault",
      reason: "invalidSample",
      isExample: false,
    }
    const bridge = nativeSession({
      devices: connected ? connectedExtractionDevices : [],
      automaticExtraction: record.summary,
      automaticExtractionSamples: record.samples,
    })
    const view = show(bridge.session)
    await act(async () => {})
    fireEvent.press(view.getByRole("tab", { name: "Automatic extraction" }))
    expect(view.getByText("Invalid measurement")).toBeTruthy()
    expect(bridge.session.saveFailedExtractionRecord).not.toHaveBeenCalled()
    jest
      .mocked(bridge.session.saveFailedExtractionRecord)
      .mockRejectedValueOnce(new Error("storageFailed"))
    fireEvent.press(view.getByText("Save extraction"))
    await view.findByText("Unable to save the extraction. Try again.")
    expect(view.queryByText("Saved")).toBeNull()
    fireEvent.press(view.getByText("Save extraction"))
    await view.findByText("Saved")
    expect(bridge.session.saveFailedExtractionRecord).toHaveBeenLastCalledWith("failed-save")
    expect(bridge.session.saveFailedExtractionRecord).toHaveBeenCalledTimes(2)
    expect(view.getByRole("button", { name: "Saved" }).props.accessibilityState.disabled).toBe(true)
    view.unmount()
  },
)
