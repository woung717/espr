import { render, fireEvent, act } from "@testing-library/react-native"

import type { DeviceRecord, EquipmentControlsSession } from "@/services/devices/types"
import { ThemeProvider } from "@/theme/context"

import { MachineControls } from "./MachineControls"

jest.mock("@expo/vector-icons", () => ({
  MaterialCommunityIcons: () => null,
}))

function device(overrides: Partial<DeviceRecord> = {}): DeviceRecord {
  return {
    id: "machine-1",
    name: "PCM",
    model: "PCM03",
    category: "machine",
    registered: true,
    state: "ready",
    operation: "idle",
    temperatureUnit: "celsius",
    temperatureSettings: {
      kind: "temperatureSettings",
      minWire: 100,
      maxWire: 200,
      presetWire: 158,
      raw: new Uint8Array(),
    },
    workParameters: {
      kind: "workParameters",
      pressure: { min: 0, max: 10, value: 8 },
      soaking: { min: 0, max: 5, value: 0 },
      standstill: { min: 0, max: 5, value: 1 },
      extraction: { min: 200, max: 300, value: 200 },
      extended: true,
      raw: new Uint8Array(),
    },
    ...overrides,
  }
}

function session(): EquipmentControlsSession {
  const noop = jest.fn(async () => {})
  return {
    applyPreset: noop,
    refreshMachine: noop,
    removePreset: jest.fn(),
    savePreset: noop,
    scaleAction: noop,
    selectSensor: noop,
    setAppointment: noop,
    setScaleTimerMode: noop,
    setTemperature: noop,
    setTemperatureUnit: noop,
    setWorkParameters: noop,
    startOperation: noop,
    startPreheat: noop,
    stopOperation: noop,
    syncClock: noop,
  } as unknown as EquipmentControlsSession
}

function show(record = device(), controls = session(), overrides: Record<string, unknown> = {}) {
  return {
    controls,
    view: render(
      <ThemeProvider>
        <MachineControls
          device={record}
          session={controls}
          korean={false}
          locked={false}
          settingsOpen={false}
          appointmentOpen={false}
          onCloseSettings={() => {}}
          onCloseAppointment={() => {}}
          {...overrides}
        />
      </ThemeProvider>,
    ),
  }
}

describe("MachineControls", () => {
  test("starts each extraction mode through the session", async () => {
    const { controls, view } = show()
    fireEvent.press(view.getByLabelText("Start hot water"))
    await act(async () => {})
    expect(controls.startOperation).toHaveBeenCalledWith("machine-1", "hotWater")
    fireEvent.press(view.getByLabelText("Start extraction"))
    await act(async () => {})
    expect(controls.startOperation).toHaveBeenCalledWith("machine-1", "onlyExtraction")
    fireEvent.press(view.getByLabelText("Start heated extraction"))
    await act(async () => {})
    expect(controls.startOperation).toHaveBeenCalledWith("machine-1", "hotExtraction")
  })

  test("a running machine exposes a stop action", async () => {
    const { controls, view } = show(device({ machineState: 5, operation: "running" }))
    fireEvent.press(view.getByText("Stop machine"))
    await act(async () => {})
    expect(controls.stopOperation).toHaveBeenCalledWith("machine-1")
  })

  test("locked controls are disabled", () => {
    const { view } = show(device(), session(), { locked: true })
    expect(view.getByLabelText("Start heated extraction")).toBeDisabled()
    expect(view.getByLabelText("Start hot water")).toBeDisabled()
    expect(view.getByLabelText("Start extraction")).toBeDisabled()
  })

  test.each([
    ["heated extraction", 1],
    ["heating only", 5],
  ])("preheating with %s exposes the stop-preheat action", async (_label, machineState) => {
    const { controls, view } = show(
      device({ preheating: true, machineState, operation: "running" }),
    )
    expect(view.queryByLabelText("Stop machine")).toBeNull()
    fireEvent.press(view.getByLabelText("Stop preheat"))
    await act(async () => {})
    expect(controls.stopOperation).toHaveBeenCalledWith("machine-1")
  })

  test("a disconnected device renders nothing", () => {
    const { view } = show(device({ state: "disconnected" }))
    expect(view.toJSON()).toBeNull()
  })

  test("stale machine state triggers a read-only refresh", async () => {
    jest.useFakeTimers()
    try {
      const { controls } = show(device({ receivedAtMs: 0 }))
      await act(async () => {
        jest.advanceTimersByTime(6000)
      })
      expect(controls.refreshMachine).toHaveBeenCalledWith("machine-1")
    } finally {
      jest.useRealTimers()
    }
  })
})
