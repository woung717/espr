import { createRef } from "react"
import { fireEvent, render } from "@testing-library/react-native"

import { TextField, type TextFieldAccessoryProps } from "./TextField"
import { ThemeProvider } from "../theme/context"

function show(ui: React.ReactNode) {
  return render(<ThemeProvider>{ui}</ThemeProvider>)
}

describe("TextField", () => {
  test("renders label, value, helper and forwards text changes", () => {
    const onChangeText = jest.fn()
    const view = show(
      <TextField
        label="Dose"
        helper="Grams in the basket"
        value="18"
        onChangeText={onChangeText}
      />,
    )
    expect(view.getByText("Dose")).toBeTruthy()
    expect(view.getByText("Grams in the basket")).toBeTruthy()
    fireEvent.changeText(view.getByDisplayValue("18"), "20")
    expect(onChangeText).toHaveBeenCalledWith("20")
  })

  test("disabled fields do not accept edits", () => {
    const view = show(<TextField label="Dose" value="18" editable={false} />)
    expect(view.getByDisplayValue("18")).toBeDisabled()
    const statusDisabled = show(<TextField label="Dose" value="18" status="disabled" />)
    expect(statusDisabled.getByDisplayValue("18")).toBeDisabled()
  })

  test("passes status, editability and multiline to both accessories", () => {
    const LeftAccessory = jest.fn((_props: TextFieldAccessoryProps) => null)
    const RightAccessory = jest.fn((_props: TextFieldAccessoryProps) => null)
    show(
      <TextField
        value=""
        multiline
        status="error"
        editable={false}
        LeftAccessory={LeftAccessory}
        RightAccessory={RightAccessory}
      />,
    )
    expect(LeftAccessory.mock.calls[0][0]).toMatchObject({
      status: "error",
      editable: false,
      multiline: true,
    })
    expect(RightAccessory.mock.calls[0][0]).toMatchObject({
      status: "error",
      editable: false,
      multiline: true,
    })
  })

  test("forwards the native input ref for imperative focus", () => {
    const ref = createRef<React.ComponentRef<typeof TextField>>()
    show(<TextField ref={ref} value="18" />)
    expect(ref.current).toBeTruthy()
    expect(typeof ref.current?.focus).toBe("function")
    ref.current?.focus()
  })

  test("multiline and placeholder props reach the native input", () => {
    const view = show(<TextField placeholder="Target" multiline value="" />)
    expect(view.getByPlaceholderText("Target").props.multiline).toBe(true)
  })
})
