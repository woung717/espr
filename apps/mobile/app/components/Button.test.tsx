import { fireEvent, render } from "@testing-library/react-native"

import { Button, type ButtonAccessoryProps } from "./Button"
import { ThemeProvider } from "../theme/context"

describe("Button", () => {
  test("renders its label as an accessible button and fires onPress", () => {
    const onPress = jest.fn()
    const view = render(
      <ThemeProvider>
        <Button text="Save" onPress={onPress} />
      </ThemeProvider>,
    )
    const button = view.getByRole("button", { name: "Save" })
    fireEvent.press(button)
    expect(onPress).toHaveBeenCalledTimes(1)
  })

  test("disabled buttons do not fire and expose the disabled state", () => {
    const onPress = jest.fn()
    const view = render(
      <ThemeProvider>
        <Button text="Save" disabled onPress={onPress} />
      </ThemeProvider>,
    )
    const button = view.getByRole("button", { name: "Save" })
    expect(button).toBeDisabled()
    fireEvent.press(button)
    expect(onPress).not.toHaveBeenCalled()
  })

  test("renders presets, accessories and nested children", () => {
    const LeftAccessory = jest.fn((_props: ButtonAccessoryProps) => null)
    const RightAccessory = jest.fn((_props: ButtonAccessoryProps) => null)
    const view = render(
      <ThemeProvider>
        <Button
          preset="filled"
          LeftAccessory={LeftAccessory}
          RightAccessory={RightAccessory}
          disabled
        >
          <></>
        </Button>
      </ThemeProvider>,
    )
    expect(view.toJSON()).toBeTruthy()
    expect(LeftAccessory.mock.calls[0][0]).toMatchObject({ disabled: true })
    expect(RightAccessory.mock.calls[0][0]).toMatchObject({ disabled: true })
  })
})
