import { ScrollView } from "react-native"
import { fireEvent, render } from "@testing-library/react-native"

import { ThemeProvider } from "@/theme/context"

import { TimeWheel } from "./TimeWheel"

const mockScrollTo = jest.fn()
jest.mock("react-native", () => {
  const actual = jest.requireActual("react-native")
  const React = jest.requireActual("react")
  const mocked = Object.create(actual)
  Object.defineProperty(mocked, "ScrollView", {
    value: React.forwardRef(function MockScrollView(props: { children?: unknown }, ref: unknown) {
      React.useImperativeHandle(ref, () => ({ scrollTo: mockScrollTo }))
      return React.createElement(actual.View, props, props.children)
    }),
  })
  return mocked
})

function wheel(value: number, onChange: jest.Mock, disabled = false, max = 59) {
  return (
    <ThemeProvider>
      <TimeWheel
        label="Minute"
        value={value}
        max={max}
        onChange={onChange}
        disabled={disabled}
        testID="minute-wheel"
      />
    </ThemeProvider>
  )
}

test("centers the selected minute after layout and content size settle", () => {
  const onChange = jest.fn()
  const view = render(wheel(7, onChange))
  const scroll = view.UNSAFE_getByType(ScrollView)
  fireEvent(view.getByTestId("minute-wheel-window"), "layout", {
    nativeEvent: { layout: { width: 224, height: 46 } },
  })
  mockScrollTo.mockClear()
  fireEvent(scroll, "contentSizeChange", 3528, 46)
  expect(mockScrollTo).toHaveBeenLastCalledWith({ x: 7 * 56, animated: false })
  expect(onChange).not.toHaveBeenCalled()
})

test("settles a dragged minute and clamps the result", () => {
  const onChange = jest.fn()
  const view = render(wheel(7, onChange))
  const scroll = view.UNSAFE_getByType(ScrollView)
  fireEvent(scroll, "momentumScrollEnd", { nativeEvent: { contentOffset: { x: 12 * 56 } } })
  expect(onChange).toHaveBeenCalledWith(12)
  fireEvent(scroll, "momentumScrollEnd", { nativeEvent: { contentOffset: { x: 9999 } } })
  expect(onChange).toHaveBeenLastCalledWith(59)
})

test("centers zero and keeps a single-item wheel inert at its bounds", () => {
  const onChange = jest.fn()
  const view = render(wheel(0, onChange, false, 0))
  const scroll = view.UNSAFE_getByType(ScrollView)
  fireEvent(view.getByTestId("minute-wheel-window"), "layout", {
    nativeEvent: { layout: { width: 224, height: 46 } },
  })
  mockScrollTo.mockClear()
  fireEvent(scroll, "contentSizeChange", 224, 46)
  expect(mockScrollTo).toHaveBeenLastCalledWith({ x: 0, animated: false })
  fireEvent(scroll, "momentumScrollEnd", { nativeEvent: { contentOffset: { x: 9999 } } })
  fireEvent(view.getByTestId("minute-wheel"), "accessibilityAction", {
    nativeEvent: { actionName: "increment" },
  })
  fireEvent(view.getByTestId("minute-wheel"), "accessibilityAction", {
    nativeEvent: { actionName: "decrement" },
  })
  expect(onChange).not.toHaveBeenCalled()
})

test("accessibility increments and decrements respect bounds and disabled state", () => {
  const onChange = jest.fn()
  const view = render(wheel(7, onChange))
  fireEvent(view.getByTestId("minute-wheel"), "accessibilityAction", {
    nativeEvent: { actionName: "increment" },
  })
  expect(onChange).toHaveBeenLastCalledWith(8)
  fireEvent(view.getByTestId("minute-wheel"), "accessibilityAction", {
    nativeEvent: { actionName: "decrement" },
  })
  expect(onChange).toHaveBeenLastCalledWith(6)

  view.rerender(wheel(59, onChange))
  fireEvent(view.getByTestId("minute-wheel"), "accessibilityAction", {
    nativeEvent: { actionName: "increment" },
  })
  expect(onChange).toHaveBeenCalledTimes(2)

  view.rerender(wheel(7, onChange, true))
  fireEvent(view.getByTestId("minute-wheel"), "accessibilityAction", {
    nativeEvent: { actionName: "increment" },
  })
  const scroll = view.UNSAFE_getByType(ScrollView)
  fireEvent(scroll, "momentumScrollEnd", { nativeEvent: { contentOffset: { x: 12 * 56 } } })
  expect(onChange).toHaveBeenCalledTimes(2)
})
