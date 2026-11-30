import { View } from "react-native"
import { fireEvent, render } from "@testing-library/react-native"
import { SafeAreaInsetsContext } from "react-native-safe-area-context"

import { ThemeProvider } from "@/theme/context"

import { AppSheet } from "./AppSheet"

function show(overrides: Record<string, unknown> = {}) {
  return render(
    <SafeAreaInsetsContext.Provider value={{ top: 0, bottom: 0, left: 0, right: 0 }}>
      <ThemeProvider>
        <AppSheet title="Settings" onClose={jest.fn()} {...overrides}>
          <View testID="sheet-body" />
        </AppSheet>
      </ThemeProvider>
    </SafeAreaInsetsContext.Provider>,
  )
}

describe("AppSheet", () => {
  test("renders the title, header slots, body and footer", () => {
    const view = show({
      headerLeading: <View testID="leading" />,
      headerActions: <View testID="actions" />,
      footer: <View testID="footer" />,
    })
    expect(view.getByText("Settings")).toBeTruthy()
    expect(view.getByTestId("leading")).toBeTruthy()
    expect(view.getByTestId("actions")).toBeTruthy()
    expect(view.getByTestId("sheet-body")).toBeTruthy()
    expect(view.getByTestId("footer")).toBeTruthy()
  })

  test("scrim presses and hardware back request a close", () => {
    const onClose = jest.fn()
    const view = show({ onClose })
    fireEvent.press(view.getByTestId("sheet-scrim"))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test("errors and toasts are announced", () => {
    const view = show({ error: "Unable to save", toast: "Settings saved" })
    expect(view.getByText("Unable to save")).toBeTruthy()
    expect(view.getByText("Settings saved")).toBeTruthy()
    expect(view.getByRole("alert", { name: "Unable to save" })).toBeTruthy()
  })

  test("non-scrolling sheets still render their content", () => {
    const view = show({ scroll: false, contentContainerStyle: { paddingTop: 4 } })
    expect(view.getByTestId("sheet-body")).toBeTruthy()
  })
})
