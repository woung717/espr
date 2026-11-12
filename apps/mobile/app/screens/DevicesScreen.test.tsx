import { act, fireEvent, render, waitFor } from "@testing-library/react-native"

import { ThemeProvider } from "@/theme/context"

import { DevicesScreen } from "./DevicesScreen"
import { shouldRefreshMachine } from "./equipment/controls"
import type { DeviceSession, SessionSnapshot } from "../../modules/device-session"

jest.mock("../../modules/device-session", () => ({
  deviceSession: null,
  MACHINE_MODELS: ["PCM03", "PCM03S", "PCM03SPRO", "PCM03SMAX"],
  SCALE_MODELS: ["DOT", "BASIC3", "ESPRO"],
}))

jest.mock("@expo/vector-icons", () => ({
  Feather: () => null,
  MaterialCommunityIcons: () => null,
}))

function nativeSession(initial?: Partial<SessionSnapshot>) {
  let listener: ((state: SessionSnapshot) => void) | undefined
  const state: SessionSnapshot = {
    scanning: false,
    bluetoothState: "poweredOn",
    candidates: [],
    devices: [],
    ...initial,
  }
  const session: DeviceSession = {
    resume: jest.fn(async () => {}),
    getState: jest.fn(async () => state),
    scan: jest.fn(async () => {}),
    stopScan: jest.fn(async () => {}),
    setAppointment: jest.fn(async () => {}),
    syncClock: jest.fn(async () => {}),
    setWorkParameters: jest.fn(async () => {}),
    refreshSettings: jest.fn(async () => {}),
    startOperation: jest.fn(async () => {}),
    stopOperation: jest.fn(async () => {}),
    refreshMachine: jest.fn(async () => {}),
    setTemperature: jest.fn(async () => {}),
    setTemperatureUnit: jest.fn(async () => {}),
    savePreset: jest.fn(async () => {}),
    removePreset: jest.fn(async () => {}),
    selectDevice: jest.fn(async () => {}),
    unregister: jest.fn(async () => {}),
    selectSensor: jest.fn(async () => {}),
    setScaleTimerMode: jest.fn(async () => {}),
    scaleAction: jest.fn(async () => {}),
    register: jest.fn(async () => {}),
    addListener: jest.fn((_event, callback) => {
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
    <ThemeProvider>
      <DevicesScreen session={session} />
    </ThemeProvider>,
  )
}

test("an empty registration screen searches through the native session", async () => {
  const bridge = nativeSession()
  const view = show(bridge.session)
  await waitFor(() => expect(bridge.session.getState).toHaveBeenCalled())
  expect(view.getByText("Connect your equipment")).toBeTruthy()
  fireEvent.press(view.getByText("Find nearby devices"))
  await waitFor(() => expect(bridge.session.scan).toHaveBeenCalledTimes(1))
})

test("registration asks the session to detect the model instead of presenting a model picker", async () => {
  const bridge = nativeSession({
    candidates: [{ id: "machine", name: "Hi-t-1", rssi: -42, models: ["PCM03", "PCM03SMAX"] }],
  })
  const view = show(bridge.session)
  await view.findByText("Hi-t-1")
  expect(view.queryByLabelText("PCM03SMAX")).toBeNull()
  fireEvent.press(view.getByText("Connect and register"))
  await waitFor(() => expect(bridge.session.selectDevice).toHaveBeenCalledWith("machine"))
  expect(view.queryByText("Your brew station")).toBeNull()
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
  expect(view.getByText("Your brew station")).toBeTruthy()
  expect(view.getByText("60 °C")).toBeTruthy()
})

test("a mismatched model stays on registration and offers an actionable error", async () => {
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
  expect(view.getByText("Connect your equipment")).toBeTruthy()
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
  const bridge = nativeSession({ devices: [machine, scale] })
  const view = show(bridge.session)
  await view.findByText("36.0 g")
  expect(view.getByText("60 °C")).toBeTruthy()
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
  await view.findByText("Your brew station")
  fireEvent.press(view.getByText("Start extraction"))
  await waitFor(() =>
    expect(bridge.session.startOperation).toHaveBeenCalledWith("machine", "onlyExtraction"),
  )
  fireEvent.press(view.getByLabelText("Machine settings"))
  fireEvent.press(view.getByLabelText("Target temperature 70"))
  fireEvent.press(view.getByText("Set temperature"))
  await waitFor(() =>
    expect(bridge.session.setTemperature).toHaveBeenCalledWith("machine", 70, "celsius"),
  )
  expect(await view.findByText("Settings saved")).toBeTruthy()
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
  await view.findByText("Your brew station")
  fireEvent.press(view.getByLabelText("Machine settings"))
  await view.findByText("92 °C")
  for (let index = 0; index < 5; index++)
    fireEvent.press(view.getByLabelText("Increase Target temperature"))
  expect(await view.findByText("96 °C")).toBeTruthy()
  fireEvent.press(view.getByText("Set temperature"))
  await waitFor(() =>
    expect(bridge.session.setTemperature).toHaveBeenCalledWith("machine", 96, "celsius"),
  )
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

test("extraction settings use sliders and time presets live in a separate sheet", async () => {
  const appointment = {
    mode: 0,
    hour: 7,
    minute: 30,
    tip: "silent" as const,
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
  await view.findByText("Your brew station")
  fireEvent.press(view.getByLabelText("Machine settings"))
  expect(view.queryByText("Save time preset")).toBeNull()
  fireEvent(view.getByLabelText("Extraction pressure"), "accessibilityAction", {
    nativeEvent: { actionName: "increment" },
  })
  fireEvent.press(view.getByText("Save extraction settings"))
  await waitFor(() =>
    expect(bridge.session.setWorkParameters).toHaveBeenCalledWith("machine", {
      pressure: 1,
      soaking: 2,
      standstill: 3,
      extraction: 20,
    }),
  )
  fireEvent.press(view.getByLabelText("Close"))
  fireEvent.press(view.getByLabelText("Time preset"))
  expect(view.getByText("Save time preset")).toBeTruthy()
  fireEvent.press(view.getByText("Save time preset"))
  await waitFor(() =>
    expect(bridge.session.setAppointment).toHaveBeenCalledWith("machine", appointment),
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
  fireEvent.press(view.getByText("Reset"))
  await waitFor(() =>
    expect(bridge.session.scaleAction).toHaveBeenCalledWith("scale", "resetTimer"),
  )
})
