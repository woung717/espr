import { render } from "@testing-library/react-native"
import { SafeAreaInsetsContext } from "react-native-safe-area-context"

import { ThemeProvider } from "@/theme/context"

import { ExtractionCoolingSheet } from "./ExtractionCoolingSheet"

function show() {
  return render(
    <SafeAreaInsetsContext.Provider value={{ top: 0, bottom: 0, left: 0, right: 0 }}>
      <ThemeProvider>
        <ExtractionCoolingSheet
          korean={false}
          temperatureText={96}
          temperatureUnit="C"
          targetTemperatureText="93°C"
        />
      </ThemeProvider>
    </SafeAreaInsetsContext.Provider>,
  )
}

test("the cooling sheet shows the wait and both temperatures", () => {
  const view = show()
  expect(view.getByText("Extraction progress")).toBeTruthy()
  expect(view.getByTestId("automatic-cooling")).toHaveTextContent(
    "Waiting for the machine to cool to the extraction temperature…",
  )
  expect(view.getByText("Extraction temperature")).toBeTruthy()
  expect(view.getByTestId("automatic-cooling-temperature")).toHaveTextContent("96°C")
  expect(view.getByTestId("automatic-cooling-target-temperature")).toHaveTextContent("93°C")
})
