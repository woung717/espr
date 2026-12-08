import { fireEvent, render } from "@testing-library/react-native"

import { ThemeProvider } from "@/theme/context"

import { ExtractionSetupCard } from "./ExtractionSetupCard"

jest.mock("@expo/vector-icons", () => ({
  Feather: () => null,
  MaterialCommunityIcons: () => null,
}))

const baseProps = {
  korean: false,
  devSimulation: false,
  active: false,
  busy: false,
  requesting: false,
  cooling: false,
  ready: true,
  temperatureText: 93,
  temperatureUnit: "C",
  weightText: "36.0 g",
  selectedRecipe: {
    temperature: 93,
    unit: "celsius" as const,
    pressure: 8,
    soaking: 0,
    standstill: 1,
    extraction: 200,
  },
  recipeTemperatureText: "93 °C",
  settingsAvailable: true,
  dose: "18",
  target: "36",
  mode: "hotExtraction" as const,
  onChangeDose: jest.fn(),
  onNudgeDose: jest.fn(),
  onChangeTarget: jest.fn(),
  onNudgeTarget: jest.fn(),
  onChangeMode: jest.fn(),
  onSelectSection: jest.fn(),
  onConnect: jest.fn(),
  onStart: jest.fn(),
}

function show(overrides: Record<string, unknown> = {}) {
  return render(
    <ThemeProvider>
      <ExtractionSetupCard connected {...baseProps} {...overrides} />
    </ThemeProvider>,
  )
}

describe("ExtractionSetupCard", () => {
  test("shows readings, recipe metrics and the dose-target ratio", () => {
    const view = show()
    expect(view.getByLabelText("Machine: 93°C")).toBeTruthy()
    expect(view.getByLabelText("Scale: 36.0 g")).toBeTruthy()
    expect(view.getByText("1 : 2.0")).toBeTruthy()
    expect(view.getByTestId("automatic-recipe-temperature")).toHaveTextContent("93 °C")
    expect(view.getByTestId("automatic-recipe-pressure")).toHaveTextContent("8")
    expect(view.getByTestId("automatic-recipe-time")).toHaveTextContent("200 s")
    expect(view.getByTestId("automatic-recipe-soaking")).toHaveTextContent("0 s")
    expect(view.getByTestId("automatic-recipe-standstill")).toHaveTextContent("1 s")
  })

  test("selecting a recipe metric opens the matching settings section", () => {
    const onSelectSection = jest.fn()
    const view = show({ onSelectSection })
    fireEvent.press(view.getByLabelText("Target temperature: 93 °C"))
    expect(onSelectSection).toHaveBeenLastCalledWith("temperature")
    fireEvent.press(view.getByLabelText("Pressure: 8"))
    expect(onSelectSection).toHaveBeenLastCalledWith("pressure")
    fireEvent.press(view.getByLabelText("Pre-infusion wait: 1 s"))
    expect(onSelectSection).toHaveBeenLastCalledWith("wait")
  })

  test("edits dose, target and extraction mode through the supplied callbacks", () => {
    const onChangeDose = jest.fn()
    const onChangeTarget = jest.fn()
    const onChangeMode = jest.fn()
    const onNudgeDose = jest.fn()
    const onNudgeTarget = jest.fn()
    const view = show({ onChangeDose, onChangeTarget, onChangeMode, onNudgeDose, onNudgeTarget })
    fireEvent.changeText(view.getByLabelText("Dose (g)"), "20")
    expect(onChangeDose).toHaveBeenCalledWith("20")
    fireEvent.changeText(view.getByLabelText("Target yield (g)"), "40")
    expect(onChangeTarget).toHaveBeenCalledWith("40")
    fireEvent.press(view.getByLabelText("Decrease dose"))
    expect(onNudgeDose).toHaveBeenCalledWith(-0.5)
    fireEvent.press(view.getByLabelText("Increase target yield"))
    expect(onNudgeTarget).toHaveBeenCalledWith(1)
    fireEvent.press(view.getByText("Brew"))
    expect(onChangeMode).toHaveBeenCalledWith("onlyExtraction")
  })

  test("start is available only when ready and idle", () => {
    const onStart = jest.fn()
    const ready = show({ onStart })
    fireEvent.press(ready.getByTestId("automatic-start"))
    expect(onStart).toHaveBeenCalledTimes(1)
    const busy = show({ busy: true })
    expect(busy.getByTestId("automatic-start")).toBeDisabled()
    const waiting = show({ ready: false })
    expect(waiting.getByTestId("automatic-start")).toBeDisabled()
  })

  test("a cooldown wait is visible while the start request is pending", () => {
    const view = show({ requesting: true, busy: true, cooling: true })
    expect(view.getByTestId("automatic-cooling")).toHaveTextContent(
      "Waiting for the machine to cool to the target temperature…",
    )
    expect(view.getByTestId("automatic-start")).toBeDisabled()
  })

  test("disconnected state offers the connection action instead of brew controls", () => {
    const onConnect = jest.fn()
    const view = show({ connected: false, onConnect })
    expect(view.getByText("Device connections required")).toBeTruthy()
    expect(view.queryByTestId("automatic-start")).toBeNull()
    fireEvent.press(view.getByText("Connect devices"))
    expect(onConnect).toHaveBeenCalledTimes(1)
  })

  test("active extraction and errors are surfaced", () => {
    const view = show({ active: true, error: "Machine timed out" })
    expect(
      view.getByText(
        "Keep the app open during automatic extraction. Leaving the app requests a stop.",
      ),
    ).toBeTruthy()
    expect(view.getByText("Machine timed out")).toBeTruthy()
  })
})
