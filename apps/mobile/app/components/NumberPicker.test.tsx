import { ScrollView } from "react-native"
import { fireEvent, render } from "@testing-library/react-native"

import { NumberPicker } from "@/components/NumberPicker"
import { ThemeProvider } from "@/theme/context"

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
jest.mock("@expo/vector-icons", () => ({ Feather: () => null }))

test("centers the configured temperature after scroll content is laid out", () => {
  const onChange = jest.fn()
  const view = render(
    <ThemeProvider>
      <NumberPicker
        label="Temperature"
        value={92}
        min={38}
        max={96}
        unit="°C"
        decreaseLabel="Decrease"
        increaseLabel="Increase"
        onChange={onChange}
      />
    </ThemeProvider>,
  )
  const scroll = view.UNSAFE_getByType(ScrollView)
  fireEvent(scroll, "layout", { nativeEvent: { layout: { width: 224, height: 46 } } })
  mockScrollTo.mockClear()
  // Native content dimensions arrive after the first viewport layout and render.
  fireEvent(scroll, "contentSizeChange", 3472, 46)
  expect(mockScrollTo).toHaveBeenLastCalledWith({ x: (92 - 38) * 56, animated: false })
  expect(onChange).not.toHaveBeenCalled()
})

test("recenters when the selected value changes after layout", () => {
  const onChange = jest.fn()
  const picker = (value: number) => (
    <ThemeProvider>
      <NumberPicker
        label="Temperature"
        value={value}
        min={38}
        max={96}
        unit="°C"
        decreaseLabel="Decrease"
        increaseLabel="Increase"
        onChange={onChange}
      />
    </ThemeProvider>
  )
  const view = render(picker(92))
  const scroll = view.UNSAFE_getByType(ScrollView)
  fireEvent(scroll, "layout", { nativeEvent: { layout: { width: 224, height: 46 } } })
  fireEvent(scroll, "contentSizeChange", 3472, 46)
  mockScrollTo.mockClear()
  view.rerender(picker(90))
  expect(mockScrollTo).toHaveBeenLastCalledWith({ x: (90 - 38) * 56, animated: false })
})
