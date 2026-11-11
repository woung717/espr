import { act, fireEvent, render, waitFor } from "@testing-library/react-native"

import { ThemeProvider } from "@/theme/context"

import { DevicesScreen } from "./DevicesScreen"
import type { DeviceSession, SessionSnapshot } from "../../modules/device-session"

jest.mock("../../modules/device-session", () => ({
  deviceSession: null,
  MACHINE_MODELS: ["PCM03", "PCM03S", "PCM03SPRO", "PCM03SMAX"],
  SCALE_MODELS: ["DOT", "BASIC3", "ESPRO"],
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

test("model selection is sent to the native session before registration completes", async () => {
  const bridge = nativeSession({
    candidates: [{ id: "machine", name: "Hi-t-1", rssi: -42, models: ["PCM03", "PCM03SMAX"] }],
  })
  const view = show(bridge.session)
  await view.findByText("Hi-t-1")
  fireEvent.press(view.getByLabelText("PCM03SMAX"))
  fireEvent.press(view.getByText("Connect and register"))
  await waitFor(() =>
    expect(bridge.session.selectDevice).toHaveBeenCalledWith("machine", "PCM03SMAX"),
  )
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
  expect(view.getByText("Temperature  60 °C")).toBeTruthy()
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
  expect(view.getByText(/does not match the selected model/)).toBeTruthy()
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
  await view.findByText("Weight  36.0 g")
  expect(view.getByText("Temperature  60 °C")).toBeTruthy()
  bridge.emit({ devices: [machine, { ...scale, state: "disconnected", weightGrams: null }] })
  expect(view.queryByText("Weight  36.0 g")).toBeNull()
  expect(view.getByText("Temperature  60 °C")).toBeTruthy()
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
  fireEvent.press(view.getByText("Machine settings"))
  fireEvent.changeText(view.getByLabelText("Target temperature"), "70")
  fireEvent.press(view.getByText("Set temperature"))
  await waitFor(() =>
    expect(bridge.session.setTemperature).toHaveBeenCalledWith("machine", 70, "celsius"),
  )
})
