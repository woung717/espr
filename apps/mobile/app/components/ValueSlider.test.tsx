import { fireEvent, render } from "@testing-library/react-native"
import { State } from "react-native-gesture-handler"
import { fireGestureHandler, getByGestureTestId } from "react-native-gesture-handler/jest-utils"

import { ValueSlider } from "@/components/ValueSlider"
import { ThemeProvider } from "@/theme/context"

function renderSlider(onChange = jest.fn(), onCommit = jest.fn()) {
  const view = render(
    <ThemeProvider>
      <ValueSlider
        label="Pressure"
        value={0}
        min={0}
        max={10}
        onChange={onChange}
        onCommit={onCommit}
      />
    </ThemeProvider>,
  )
  fireEvent(view.getByTestId("slider-track-area"), "layout", {
    nativeEvent: { layout: { width: 200 } },
  })
  return { onCommit, onChange, view }
}

function gesture(events: Parameters<typeof fireGestureHandler>[1], id = "value-slider-gesture") {
  fireGestureHandler(getByGestureTestId(id), events)
}

test("a drag previews while moving and commits once on release", () => {
  const onCommit = jest.fn()
  const onChange = jest.fn(() => expect(onCommit).not.toHaveBeenCalled())
  renderSlider(onChange, onCommit)
  gesture([
    { state: State.BEGAN, x: 10, y: 0 },
    { state: State.ACTIVE, x: 10, y: 0 },
    { x: 110, y: 0 },
    { x: 150, y: 0 },
    { state: State.END, x: 150, y: 0 },
  ])
  expect(onChange).toHaveBeenLastCalledWith(7)
  expect(onCommit).toHaveBeenCalledTimes(1)
  expect(onCommit).toHaveBeenCalledWith(7)
})

test("a tap-up commits without dragging", () => {
  const { onCommit, onChange } = renderSlider()
  gesture(
    [
      { state: State.BEGAN, x: 110, y: 0 },
      { state: State.END, x: 110, y: 0 },
    ],
    "value-slider-tap",
  )
  expect(onChange).toHaveBeenCalledWith(5)
  expect(onCommit).toHaveBeenCalledWith(5)
})

test("a tap on the current value does not write a setting", () => {
  const { onCommit, onChange } = renderSlider()
  gesture(
    [
      { state: State.BEGAN, x: 10, y: 0 },
      { state: State.END, x: 10, y: 0 },
    ],
    "value-slider-tap",
  )
  expect(onChange).not.toHaveBeenCalled()
  expect(onCommit).not.toHaveBeenCalled()
})

test("a canceled gesture restores the starting value without a setting", () => {
  const { onCommit, onChange } = renderSlider()
  gesture([
    { state: State.BEGAN, x: 10, y: 0 },
    { state: State.ACTIVE, x: 110, y: 0 },
    { x: 150, y: 0 },
    { state: State.CANCELLED, x: 150, y: 0 },
  ])
  expect(onCommit).not.toHaveBeenCalled()
  expect(onChange).toHaveBeenLastCalledWith(0)
})

test("the drag keeps tracking while the finger stays outside the track", () => {
  const { onCommit, onChange } = renderSlider()
  gesture([
    { state: State.BEGAN, x: 10, y: 0 },
    { state: State.ACTIVE, x: 10, y: 0 },
    { x: 110, y: -120 },
    { x: 150, y: 160 },
    { state: State.END, x: 150, y: 160 },
  ])
  expect(onChange).toHaveBeenLastCalledWith(7)
  expect(onCommit).toHaveBeenCalledWith(7)
})
