import { fireEvent, render } from "@testing-library/react-native"

import { translationsFor } from "@/i18n"
import type { DeviceRecord } from "@/services/devices/types"
import { ThemeProvider } from "@/theme/context"

import { PreheatSettings } from "./PreheatSettings"

const t = translationsFor("en").equipment

function machine(overrides: Partial<DeviceRecord> = {}): DeviceRecord {
  return {
    id: "machine-1",
    name: "PCM",
    model: "PCM03",
    category: "machine",
    registered: true,
    state: "ready",
    temperatureUnit: "celsius",
    temperatureSettings: {
      kind: "temperatureSettings",
      minWire: 100,
      maxWire: 200,
      presetWire: 158,
      raw: new Uint8Array(),
    },
    ...overrides,
  }
}

function show(overrides: Record<string, unknown> = {}) {
  return render(
    <ThemeProvider>
      <PreheatSettings
        device={machine()}
        t={t}
        pending={false}
        unavailable={false}
        locked={false}
        onStart={jest.fn()}
        {...overrides}
      />
    </ThemeProvider>,
  )
}

describe("PreheatSettings", () => {
  test("shows the current target and starts at the upper bound by default", () => {
    const onStart = jest.fn()
    const view = show({ onStart })
    expect(view.getByText(t.preheatHint)).toBeTruthy()
    expect(view.getByText(`${t.temperature}: 70 °C`)).toBeTruthy()
    expect(view.getByRole("switch", { name: t.preheatExtraction }).props.value).toBe(true)
    fireEvent.press(view.getByText(t.startPreheat))
    expect(onStart).toHaveBeenCalledWith(93, "celsius", true)
  })

  test("loads the previous extraction choice and can heat without extraction", () => {
    const onStart = jest.fn()
    const view = show({
      device: machine({ preheatExtraction: false }),
      onStart,
    })
    const toggle = view.getByRole("switch", { name: t.preheatExtraction })
    expect(toggle.props.value).toBe(false)
    expect(view.getByText(t.preheatHeatOnlyHint)).toBeTruthy()
    fireEvent(toggle, "valueChange", true)
    expect(view.getByText(t.preheatHint)).toBeTruthy()
    fireEvent.press(view.getByText(t.startPreheat))
    expect(onStart).toHaveBeenCalledWith(93, "celsius", true)
  })

  test("honors a stored preheat temperature and adjusts it before starting", () => {
    const onStart = jest.fn()
    const view = show({
      device: machine({ preheatTemperature: { value: 80, unit: "celsius" } }),
      onStart,
    })
    fireEvent.press(view.getByLabelText(`${t.decrease} ${t.preheatTemperature}`))
    fireEvent.press(view.getByText(t.startPreheat))
    expect(onStart).toHaveBeenCalledWith(79, "celsius", true)
  })

  test("converts the stored target and bounds for Fahrenheit machines", () => {
    const onStart = jest.fn()
    const view = show({
      device: machine({
        temperatureUnit: "fahrenheit",
        preheatTemperature: { value: 158, unit: "fahrenheit" },
      }),
      onStart,
    })
    expect(view.getByText(`${t.temperature}: 158 °F`)).toBeTruthy()
    fireEvent.press(view.getByText(t.startPreheat))
    expect(onStart).toHaveBeenCalledWith(158, "fahrenheit", true)
  })

  test("pending, unavailable and locked states disable the start button", () => {
    for (const overrides of [{ pending: true }, { unavailable: true }, { locked: true }]) {
      const view = show(overrides)
      expect(view.getByText(t.startPreheat)).toBeDisabled()
      expect(view.getByRole("switch", { name: t.preheatExtraction }).props.disabled).toBe(true)
      view.unmount()
    }
  })

  test("renders nothing without temperature bounds", () => {
    const view = show({ device: machine({ temperatureSettings: null }) })
    expect(view.toJSON()).toBeNull()
  })
})
