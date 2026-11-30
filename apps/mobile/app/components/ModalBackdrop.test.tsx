import { Pressable, View } from "react-native"
import { BlurView } from "expo-blur"
import { fireEvent, render } from "@testing-library/react-native"

import { BLUR_INTENSITY, ModalBackdropProvider, useModalBackdrop } from "./ModalBackdrop"

function Probe() {
  const backdrop = useModalBackdrop()
  return (
    <>
      <View testID="content" />
      <Pressable accessibilityLabel="show" onPress={backdrop.show} />
      <Pressable accessibilityLabel="hide" onPress={backdrop.hide} />
      <Pressable accessibilityLabel="half" onPress={() => backdrop.setBlurProgress(0.52)} />
      <Pressable accessibilityLabel="full" onPress={() => backdrop.setBlurProgress(2)} />
      <Pressable accessibilityLabel="none" onPress={() => backdrop.setBlurProgress(-1)} />
    </>
  )
}

describe("ModalBackdrop", () => {
  test("renders children without a blur until a sheet is shown", () => {
    const view = render(
      <ModalBackdropProvider>
        <Probe />
      </ModalBackdropProvider>,
    )
    expect(view.getByTestId("content")).toBeTruthy()
    expect(view.UNSAFE_queryAllByType(BlurView)).toHaveLength(0)
  })

  test("show and hide track nested sheets", () => {
    const view = render(
      <ModalBackdropProvider>
        <Probe />
      </ModalBackdropProvider>,
    )
    fireEvent.press(view.getByLabelText("show"))
    fireEvent.press(view.getByLabelText("show"))
    expect(view.UNSAFE_getAllByType(BlurView)).toHaveLength(1)
    fireEvent.press(view.getByLabelText("hide"))
    expect(view.UNSAFE_getAllByType(BlurView)).toHaveLength(1)
    fireEvent.press(view.getByLabelText("hide"))
    expect(view.UNSAFE_queryAllByType(BlurView)).toHaveLength(0)
  })

  test("drag progress clamps and rounds the blur intensity", () => {
    const view = render(
      <ModalBackdropProvider>
        <Probe />
      </ModalBackdropProvider>,
    )
    fireEvent.press(view.getByLabelText("show"))
    fireEvent.press(view.getByLabelText("half"))
    expect(view.UNSAFE_getByType(BlurView).props.intensity).toBe(Math.round(BLUR_INTENSITY * 0.52))
    fireEvent.press(view.getByLabelText("full"))
    expect(view.UNSAFE_getByType(BlurView).props.intensity).toBe(BLUR_INTENSITY)
    fireEvent.press(view.getByLabelText("none"))
    expect(view.UNSAFE_getByType(BlurView).props.intensity).toBe(0)
  })

  test("using the hook outside the provider is a safe no-op", () => {
    const view = render(<Probe />)
    expect(view.getByTestId("content")).toBeTruthy()
    expect(() => fireEvent.press(view.getByLabelText("show"))).not.toThrow()
    expect(view.UNSAFE_queryAllByType(BlurView)).toHaveLength(0)
  })
})
