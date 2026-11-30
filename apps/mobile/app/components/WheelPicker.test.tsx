import { ScrollView } from "react-native"
import { fireEvent, render } from "@testing-library/react-native"

import { ThemeProvider } from "@/theme/context"

import { WheelPicker } from "./WheelPicker"

function show(overrides: Record<string, unknown> = {}) {
  return render(
    <ThemeProvider>
      <WheelPicker
        label="Hour"
        values={[1, 2, 3]}
        value={2}
        onChange={jest.fn()}
        testID="hour-wheel"
        {...overrides}
      />
    </ThemeProvider>,
  )
}

describe("WheelPicker", () => {
  test("renders every value with the current item selected", () => {
    const view = show()
    expect(view.getByTestId("hour-wheel")).toBeTruthy()
    expect(view.getByLabelText("Hour 1")).toBeTruthy()
    expect(view.getByLabelText("Hour 2").props.accessibilityState.selected).toBe(true)
    expect(view.getByLabelText("Hour 3").props.accessibilityState.selected).toBe(false)
  })

  test("selecting an item calls onChange with its value", () => {
    const onChange = jest.fn()
    const view = show({ onChange })
    fireEvent.press(view.getByLabelText("Hour 3"))
    expect(onChange).toHaveBeenCalledWith(3)
  })

  test("disabled wheels reject selection and mark items disabled", () => {
    const onChange = jest.fn()
    const view = show({ onChange, disabled: true })
    expect(view.getByLabelText("Hour 1")).toBeDisabled()
    fireEvent.press(view.getByLabelText("Hour 1"))
    expect(onChange).not.toHaveBeenCalled()
  })

  test("formats labels through the supplied formatter", () => {
    const view = show({ formatValue: (value: number) => `${value} min` })
    expect(view.getByLabelText("Hour 1 min")).toBeTruthy()
    expect(view.getByText("2 min")).toBeTruthy()
  })

  test("momentum settling snaps to the nearest item", () => {
    const onChange = jest.fn()
    const view = show({ onChange })
    const scroller = view.UNSAFE_getByType(ScrollView)
    fireEvent(scroller, "momentumScrollEnd", {
      nativeEvent: { contentOffset: { x: 112 } },
    })
    expect(onChange).toHaveBeenCalledWith(3)
  })
})
