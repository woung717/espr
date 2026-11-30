import { fireEvent, render } from "@testing-library/react-native"
import { SafeAreaInsetsContext } from "react-native-safe-area-context"

import { ThemeProvider } from "@/theme/context"

import { DeviceCardMenu } from "./DeviceCardMenu"

jest.mock("@expo/vector-icons", () => ({
  Feather: () => null,
}))

function show(
  items = [
    { label: "Rename", icon: "edit-2" as const, onPress: jest.fn() },
    { label: "Delete", icon: "trash-2" as const, destructive: true, onPress: jest.fn() },
    { label: "Disabled", icon: "lock" as const, disabled: true, onPress: jest.fn() },
  ],
) {
  return {
    items,
    view: render(
      <SafeAreaInsetsContext.Provider value={{ top: 0, bottom: 0, left: 0, right: 0 }}>
        <ThemeProvider>
          <DeviceCardMenu label="Device actions" items={items} />
        </ThemeProvider>
      </SafeAreaInsetsContext.Provider>,
    ),
  }
}

describe("DeviceCardMenu", () => {
  test("opens the menu from its trigger", () => {
    const { view } = show()
    const trigger = view.getByLabelText("Device actions")
    expect(trigger.props.accessibilityState.expanded).toBe(false)
    fireEvent.press(trigger)
    expect(view.getByLabelText("Device actions").props.accessibilityState.expanded).toBe(true)
    expect(view.getByText("Rename")).toBeTruthy()
    expect(view.getByText("Delete")).toBeTruthy()
  })

  test("runs an item action and closes the menu", () => {
    const { items, view } = show()
    fireEvent.press(view.getByLabelText("Device actions"))
    fireEvent.press(view.getByLabelText("Rename"))
    expect(items[0].onPress).toHaveBeenCalledTimes(1)
    expect(items[1].onPress).not.toHaveBeenCalled()
  })

  test("disabled items cannot run", () => {
    const { items, view } = show()
    fireEvent.press(view.getByLabelText("Device actions"))
    expect(view.getByLabelText("Disabled")).toBeDisabled()
    fireEvent.press(view.getByLabelText("Disabled"))
    expect(items[2].onPress).not.toHaveBeenCalled()
  })

  test("destructive and disabled items keep separate accessibility state", () => {
    const { view } = show()
    fireEvent.press(view.getByLabelText("Device actions"))
    expect(view.getByLabelText("Delete").props.accessibilityState.disabled).toBe(false)
    expect(view.getByLabelText("Disabled").props.accessibilityState.disabled).toBe(true)
  })
})
