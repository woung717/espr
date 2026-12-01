import { StyleSheet } from "react-native"
import { render } from "@testing-library/react-native"
import { SafeAreaInsetsContext } from "react-native-safe-area-context"

import { exampleExtraction } from "@/services/extraction/exampleExtraction"
import type { ExtractionSample, ExtractionSummary } from "@/services/extraction/types"
import { ThemeProvider } from "@/theme/context"

import { ExtractionResultSheet } from "./ExtractionResultSheet"

jest.mock("@expo/vector-icons", () => ({
  Feather: () => null,
  MaterialCommunityIcons: () => null,
}))

const baseShot = exampleExtraction().summary

function sample(temperatureC: number): ExtractionSample {
  return {
    elapsedMs: 0,
    weightGrams: 0,
    reportedFlow: null,
    controlFlow: null,
    predictedFinalGrams: null,
    machineContext: { targetTemperatureC: 93, temperatureC },
  }
}

function show(shot: ExtractionSummary, samples: ExtractionSample[]) {
  return render(
    <SafeAreaInsetsContext.Provider value={{ top: 0, bottom: 0, left: 0, right: 0 }}>
      <ThemeProvider>
        <ExtractionResultSheet
          shot={shot}
          samples={samples}
          active
          korean={false}
          session={null}
          requesting={false}
          onStop={jest.fn()}
          onDismiss={jest.fn()}
          onSaveFailed={jest.fn()}
        />
      </ThemeProvider>
    </SafeAreaInsetsContext.Provider>,
  )
}

test("heating shows the measured temperature and the target temperature", () => {
  const view = show(
    {
      ...baseShot,
      id: "heating-shot",
      mode: "hotExtraction",
      phase: "heating",
      durationMs: 0,
      machineContext: { targetTemperatureC: 93, temperatureC: 75 },
    },
    [sample(78)],
  )
  expect(view.getByText("Temperature")).toBeTruthy()
  expect(view.getByText("Target temperature")).toBeTruthy()
  expect(view.getByTestId("automatic-temperature")).toHaveTextContent("78 °C")
  expect(view.getByTestId("automatic-target-temperature")).toHaveTextContent("93 °C")
  expect(StyleSheet.flatten(view.getByTestId("automatic-temperature").props.style).fontSize).toBe(
    24,
  )
  expect(view.queryByTestId("automatic-yield")).toBeNull()
})

test("heating falls back to the shot context before the first sample arrives", () => {
  const view = show(
    {
      ...baseShot,
      id: "heating-shot",
      mode: "hotExtraction",
      phase: "heating",
      durationMs: 0,
      machineContext: { targetTemperatureC: 93, temperatureC: 75 },
    },
    [],
  )
  expect(view.getByTestId("automatic-temperature")).toHaveTextContent("75 °C")
  expect(view.getByTestId("automatic-target-temperature")).toHaveTextContent("93 °C")
})

test("extraction keeps yield, time and flow with a smaller temperature row", () => {
  const view = show(
    {
      ...baseShot,
      id: "extracting-shot",
      mode: "hotExtraction",
      phase: "extracting",
      durationMs: 0,
      machineContext: { targetTemperatureC: 93, temperatureC: 91 },
    },
    [sample(91)],
  )
  expect(view.getByTestId("automatic-yield")).toHaveTextContent("36.0 g")
  expect(view.getByTestId("automatic-flow")).toBeTruthy()
  expect(view.getByTestId("automatic-temperature")).toHaveTextContent("91 °C")
  expect(view.getByTestId("automatic-target-temperature")).toHaveTextContent("93 °C")
  expect(StyleSheet.flatten(view.getByTestId("automatic-temperature").props.style).fontSize).toBe(
    14,
  )
})

test("brew-only extraction does not show temperature metrics", () => {
  const view = show(
    {
      ...baseShot,
      id: "brew-only-shot",
      mode: "onlyExtraction",
      phase: "extracting",
      durationMs: 0,
      machineContext: { targetTemperatureC: 93, temperatureC: 91 },
    },
    [sample(91)],
  )
  expect(view.getByTestId("automatic-yield")).toBeTruthy()
  expect(view.queryByTestId("automatic-temperature")).toBeNull()
})
