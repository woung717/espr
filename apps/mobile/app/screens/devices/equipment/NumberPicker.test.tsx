import { ScrollView } from "react-native"
import { fireEvent, render } from "@testing-library/react-native"

import { ThemeProvider } from "@/theme/context"

import { NumberPicker } from "./NumberPicker"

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
