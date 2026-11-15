import { StyleSheet } from "react-native"
import { fireEvent, render } from "@testing-library/react-native"
import { SafeAreaInsetsContext } from "react-native-safe-area-context"

import type { ExtractionSample } from "@/services/extraction/types"
import { ThemeProvider } from "@/theme/context"

import { BrewingCurve } from "./BrewingCurve"

jest.mock("@expo/vector-icons", () => ({ Feather: () => null }))

const samples: ExtractionSample[] = [
  {
    elapsedMs: 0,
    weightGrams: 2,
    reportedFlow: 8,
    controlFlow: null,
    predictedFinalGrams: null,
  },
  {
    elapsedMs: 25000,
    weightGrams: 4,
    reportedFlow: 6,
    controlFlow: null,
    predictedFinalGrams: null,
  },
]

function show() {
  return render(
    <SafeAreaInsetsContext.Provider value={{ top: 0, bottom: 0, left: 0, right: 0 }}>
      <ThemeProvider>
        <BrewingCurve samples={samples} />
      </ThemeProvider>
    </SafeAreaInsetsContext.Provider>,
  )
}

test("dragging shows points on both curves and keeps the tooltip above the higher line", () => {
  const view = show()
  fireEvent(view.getByLabelText("Yield and Flow graph"), "layout", {
    nativeEvent: { layout: { width: 100, height: 160 } },
  })
  const inspect = view.getByLabelText("Inspect graph")
  fireEvent(inspect, "responderGrant", { nativeEvent: { locationX: 50, locationY: 100 } })
  expect(view.getByText("Yield  3.0 g")).toBeTruthy()
  expect(view.getByText("Flow  7.0 g/s")).toBeTruthy()
  const tooltipTop = StyleSheet.flatten(view.getByLabelText("Graph data tooltip").props.style).top
  const higherPointTop = Math.min(
    StyleSheet.flatten(view.getByTestId("chart-focus-yield").props.style).top,
    StyleSheet.flatten(view.getByTestId("chart-focus-flow").props.style).top,
  )
  expect(tooltipTop).toBeLessThan(higherPointTop)
  fireEvent(inspect, "responderMove", { nativeEvent: { locationX: 100, locationY: 100 } })
  expect(view.getByText("Yield  4.0 g")).toBeTruthy()
  expect(view.getByText("Flow  6.0 g/s")).toBeTruthy()
})

test("hiding a curve removes only that curve's inspection point", () => {
  const view = show()
  fireEvent(view.getByLabelText("Yield and Flow graph"), "layout", {
    nativeEvent: { layout: { width: 100, height: 160 } },
  })
  fireEvent(view.getByLabelText("Inspect graph"), "responderGrant", {
    nativeEvent: { locationX: 50, locationY: 100 },
  })
  fireEvent.press(view.getByLabelText("Flow curve"))
  expect(view.queryByTestId("chart-focus-flow")).toBeNull()
  expect(view.getByTestId("chart-focus-yield")).toBeTruthy()
})
